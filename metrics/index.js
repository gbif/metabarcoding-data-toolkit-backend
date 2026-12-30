import _ from 'lodash'
import { mean, std } from 'mathjs'
import {getSimilarityPlots} from './ordination.js'
import {getAccumulationCurve, getRarefactionCurve} from './rarefaction.js'
import {forEachValue, fromHDF5name, getSparseMatrix, toHDF5name, withHDF5file} from '../util/hdf5.js'
import {isValidDecimalLatitude, isValidDecimalLongitude} from '../validation/coordinates.js'

export const CARDINALITY_LIMIT = 1000 * 70000; // 1000 samples, 70000 OTUs

export const getSamplesForGeoJson = async (hdf5file) => withHDF5file(hdf5file, "r", (f) => ({
    id: f.get('sample/metadata/id').to_array(),
    decimalLatitude: f.get('sample/metadata/decimalLatitude').to_array(),
    decimalLongitude: f.get('sample/metadata/decimalLongitude').to_array()
}))

export const getSamples = async (hdf5file) => withHDF5file(hdf5file, "r", (f) => {
    const metadata = f.get('sample/metadata');
    return Object.fromEntries(metadata.keys().map(name => [fromHDF5name(name), metadata.get(name).to_array()]))
})

// Why do we put the id in the taxonomy? It is the only unique handle for an ASV, the scientificName could very well be non-unique across taxa/ASVs
const TAXONOMY_COLUMNS = ['kingdom', 'phylum', 'class', 'order', 'family', 'genus', 'id'];

/** The values of a column for the given rows, in ascending order. Reads only the parts of the file that have them. */
const readRows = (dataset, rows) => {
    const CHUNK = 1000;
    const [size] = dataset.shape;
    let start = 0;
    let end = 0;
    let values;
    return rows.map(row => {
        if(row >= end){
            start = row - row % CHUNK;
            end = Math.min(start + CHUNK, size);
            values = dataset.slice([[start, end]]);
        }
        return values[row - start];
    })
}

export const getSampleTaxonomy = async (hdf5file, sampleIndex) => withHDF5file(hdf5file, "r", (f) => {
    const idx = Number(sampleIndex);
    const rows = [];
    const readCounts = [];
    forEachValue(getSparseMatrix(f), (row, column, value) => {
        if(column === idx){
            rows.push(row);
            readCounts.push(value);
        }
    })

    const metadata = f.get("observation/metadata");
    const existing = metadata.keys();
    const headers = TAXONOMY_COLUMNS.filter(h => existing.includes(h));
    const columns = headers.map(h => readRows(metadata.get(h), rows));
    const parentMap = new Map();

    const result = rows.map((row, n) => {
        let obj = {};
        let _id = ""
        headers.forEach((header, i) => {
            const value = columns[i][n];
            obj[header] = value;
            if(i === headers.length -1){
                obj.name = value
                obj.parent = _id
                obj.rank = "ASV"
                obj.value = 1;
            } else {
                parentMap.set(`${_id}${value}_`, {parentId : _id, name: value, rank: header})
            }
            _id += value +"_"
        })
        obj.readCount = readCounts[n];
        return obj;
    })

    return [...result, ...Array.from(parentMap).map(t => ({id: t[0] || "", parent: t[1].parentId, name: t[1].name, rank: t[1].rank}))];
})

export const getTaxonomyForAllSamples = async  (hdf5file, summary) => {

    if((summary?.sampleCount || 0) * (summary?.taxonCount || 0) > CARDINALITY_LIMIT){
        // Handle cardinality limit exceeded
        throw new Error(`Cardinality limit exceeded: ${CARDINALITY_LIMIT}`);
    }

    return withHDF5file(hdf5file, "r", (f) => {
        const metadata = f.get("observation/metadata");
        const existing = metadata.keys();
        const headers = TAXONOMY_COLUMNS.filter(h => existing.includes(h));
        const columns = headers.map(h => metadata.get(h).to_array());
        const result = f.get(`sample/metadata/id`).to_array().map(id => ({id, taxonomy: []}));

        forEachValue(getSparseMatrix(f), (row, column, readCount) => {
            const obj = {};
            headers.forEach((header, i) => { obj[header] = columns[i][row] });
            if(headers.length > 0){
                obj.name = columns.at(-1)[row]
                obj.parent = ""
                obj.rank = "ASV"
                obj.value = 1;
            }
            obj.readCount = readCount;
            result[column].taxonomy.push(obj)
        })
        return result;
    })
}

export const TAXON_RANKS = ['kingdom', 'phylum', 'class', 'order', 'family', 'genus'];
const TOP_TAXA = 10;

/** The taxon of each OTU at a rank, as an index in names. OTUs without a value have 0. */
const getTaxa = (f, rank, otuCount) => {
    const names = [null];
    const taxonOfOtu = new Uint32Array(otuCount);
    const values = f.get(`observation/metadata/${rank}`)?.to_array();
    if (values) {
        const indexOf = new Map();
        values.forEach((name, otu) => {
            if (!name) {
                return;
            }
            if (!indexOf.has(name)) {
                indexOf.set(name, names.length);
                names.push(name);
            }
            taxonOfOtu[otu] = indexOf.get(name);
        });
    }
    return { names, taxonOfOtu };
}

/** The indexes in names of the taxa with the highest totals, highest first */
const getTopTaxa = ({ names, taxonOfOtu }, totalOfOtu) => {
    const totals = new Float64Array(names.length);
    totalOfOtu.forEach((total, otu) => { totals[taxonOfOtu[otu]] += total });
    return names.map((_, taxon) => taxon).slice(1)
        .filter(taxon => totals[taxon] > 0)
        .sort((a, b) => totals[b] - totals[a])
        .slice(0, TOP_TAXA);
}

/** For each OTU its number of reads, or the number of samples it is in */
const getTotalOfOtu = (matrix, byReads) => {
    const totals = new Float64Array(matrix.indptr.length - 1);
    forEachValue(matrix, (otu, sample, reads) => {
        if (reads > 0) {
            totals[otu] += byReads ? reads : 1;
        }
    });
    return totals;
}

/**
 * The reads or the number of OTUs of each sample, for the most common taxa at a rank, for all other
 * taxa together, and for the OTUs that are not classified at that rank. other and notClassified are
 * null if there are none. The values are in the order of the samples in the file.
 */
export const getTaxaPrSample = async (hdf5file, rank, byReads) => withHDF5file(hdf5file, "r", (f) => {
    const [sampleCount] = f.get("sample/ids").shape;
    const matrix = getSparseMatrix(f);
    const taxa = getTaxa(f, rank, matrix.indptr.length - 1);
    const top = getTopTaxa(taxa, getTotalOfOtu(matrix, byReads));

    const rows = Array.from({ length: top.length + 2 }, () => new Array(sampleCount).fill(0));
    const [other, notClassified] = rows.slice(top.length);
    const rowOfTaxon = taxa.names.map(() => other);
    rowOfTaxon[0] = notClassified;
    top.forEach((taxon, i) => { rowOfTaxon[taxon] = rows[i] });
    forEachValue(matrix, (otu, sample, reads) => {
        if (reads > 0) {
            rowOfTaxon[taxa.taxonOfOtu[otu]][sample] += byReads ? reads : 1;
        }
    });
    const orNull = (row) => row.some(value => value > 0) ? row : null;
    return {
        taxa: top.map((taxon, i) => ({ name: taxa.names[taxon], values: rows[i] })),
        other: orNull(other),
        notClassified: orNull(notClassified)
    };
})

/** The names of the taxa that are found most often, for each rank */
export const getMostCommonTaxa = async (hdf5file) => withHDF5file(hdf5file, "r", (f) => {
    const matrix = getSparseMatrix(f);
    const totalOfOtu = getTotalOfOtu(matrix, false);
    return Object.fromEntries(TAXON_RANKS.map(rank => {
        const taxa = getTaxa(f, rank, totalOfOtu.length);
        return [rank, getTopTaxa(taxa, totalOfOtu).map(taxon => taxa.names[taxon])];
    }));
})

// Dates and coordinates are optional, so a dataset without them just has no scope
export const getGeographicScope =  (f) => {
    // samples with a blank or invalid coordinate are left out rather than counted as 0
    const latitudes = f.get(`sample/metadata/decimalLatitude`)?.to_array().filter(isValidDecimalLatitude) ?? [];
    const longitudes = f.get(`sample/metadata/decimalLongitude`)?.to_array().filter(isValidDecimalLongitude) ?? [];
    if(latitudes.length === 0 || longitudes.length === 0){
        console.log("No valid coordinates to calculate the geographic scope from")
        return
    }
    return {
        northBoundingCoordinate: Math.max(...latitudes),
        southBoundingCoordinate: Math.min(...latitudes),
        westBoundingCoordinate: Math.min(...longitudes),
        eastBoundingCoordinate: Math.max(...longitudes)
    }
}

export const getTemporalScope =   (f) => {
    const dates = f.get(`sample/metadata/eventDate`)?.to_array();
    if(!dates){
        console.log("No eventDate to calculate the temporal scope from")
        return
    }
    return {
        from: dates.reduce((min, c) => c < min ? c : min),
        to: dates.reduce((max, c) => c > max ? c : max)
    }
}

export const getTaxonomicScope =   (f) => {

    try {
       
        const taxonomicScope = {};
        f.get("observation/metadata").keys().filter(key => ['kingdom', 'phylum', 'class', 'order', 'family'].includes(key)).forEach(key => {
            const rank = f.get(`observation/metadata/${key}`).to_array().filter(x => !!x)
            if(rank.length > 0){
            taxonomicScope[key] = [...new Set(rank)]
            }
        });
       return taxonomicScope
    } catch (error) {
        console.log(error)
        throw error
    }
   
}

export const getTotalReads =   (f) => {

    try {
       
        const data = f.get("observation/matrix/data").to_array();
       return  data.reduce((a, b) => a + b, 0)
    } catch (error) {
        console.log(error)
        throw error
    }
   
}

export const getOtuCountPrSample =   (f) => {

    try {
       
        const indptr = f.get("sample/matrix/indptr").to_array();
        const data = indptr.map((val, idx) => idx === 0 ? val : val - indptr[idx-1]).slice(1)
       return { mean: mean(...data), stdev: std(...data)}
    } catch (error) {
        console.log(error)
        throw error
    }
   
}

export const getSampleIndicesForOtu = async (hdf5file, OTUidx) => withHDF5file(hdf5file, "r", (f) => {
    const idx = Number(OTUidx);
    const indptr = f.get("observation/matrix/indptr");
    if(!Number.isInteger(idx) || idx < 0 || idx + 1 >= indptr.shape[0]){
        return []
    }
    const [start, end] = indptr.slice([[idx, idx + 2]]);
    return start === end ? [] : Array.from(f.get("observation/matrix/indices").slice([[start, end]]))
})

export const getSampleMetadataColumn = async (hdf5file, column) => withHDF5file(hdf5file, "r", (f) =>
    f.get(`sample/metadata/${toHDF5name(column)}`).to_array())

export const getSampleMetadataTypes = async (hdf5file) => withHDF5file(hdf5file, "r", (f) => {
    const metadata = f.get(`sample/metadata`);
    return metadata.keys().map(name => ({key: fromHDF5name(name), type: metadata.get(name).dtype}))
})

export const getSampleCountPrOtu =   (f) => {

    try {
       
        const indices = f.get("sample/matrix/indices").to_array();
          const data = indices.reduce((acc, curr) => {
            if(!acc[curr]){
                acc[curr] = 1
            } else {
                acc[curr] ++
            }
            return acc
        },{})  

         

        const mapped = Object.keys(data).map(key => ({key, val: data[key] })).sort((a,b)=> b.val- a.val)
        const mostFrequent = mapped.slice(0, 10)
        /* console.log('mostFrequent')
        console.log(mostFrequent) */
        const lastNonSingletonIndex = mapped.findLastIndex(e => e.val > 1);
        const singletonsTotal = mapped.length - 1 - lastNonSingletonIndex;
        const leastFrequent = mapped.slice(Math.max(lastNonSingletonIndex - 9, 0), lastNonSingletonIndex + 1)
       /*  console.log('leastFrequent')
        console.log(leastFrequent) */
       // const singletons = mapped.slice(Math.max(mapped.findLastIndex(e => e.val === 1) - 5, 0))
        f.get("observation/metadata").keys().filter(key => ['kingdom', 'phylum', 'class', 'order', 'family', 'genus', 'scientificName', 'DNA_sequence', 'id'].includes(key)).forEach(key => {
            const rank = f.get(`observation/metadata/${key}`).to_array()
            mostFrequent.forEach(e => e[key] = rank[Number(e.key)]) 
            leastFrequent.forEach(e => e[key] = rank[Number(e.key)])

        });
       return {mostFrequent, leastFrequent, singletonsTotal}
    } catch (error) {
        console.log(error)
        throw error
    }
   
}

export const getReadSumPrSample = (f) => {

    try {
      
        const data = f.get(`sample/metadata/readCount`).to_array();

       return { mean: mean(...data), stdev: std(...data)}
    } catch (error) {
        console.log(error)
        throw error
    }
   
}

export const getDNAsequenceLength = (f) => {

    try {
      
        const sequences = f.get(`observation/metadata/DNA_sequence`);
        if(!sequences){
            // optional: a dataset can be an OTU table of named taxa
            return
        }
        const data = sequences.to_array().map(s => s.length);

        let mean_;
        let stdev_;
        try {
            mean_ = mean(data)
        } catch (error) {
            console.log("metrics mean")
            console.log(error)
        }
        try {
            stdev_ = std(data)
        } catch (error) {
            console.log("metrics stdev_")
            console.log(error)
        }
       return { mean: mean_, stdev: stdev_}
    } catch (error) {
        console.log(error)
        throw error
    }
   
}

export const getSampleIds = (f) => {

    try {
      
        const data = f.get(`sample/ids`).to_array();

       return data
    } catch (error) {
        console.log(error)
        throw error
    }
   
}

/**
 * The number of reads and of OTUs in each sample, and its Shannon diversity (natural logarithm).
 * They have the same order as the samples in the file. A sample without reads has no Shannon
 * diversity, which is null.
 */
export const getSampleDiversity = async (hdf5file) => withHDF5file(hdf5file, "r", (f) => {
    const { data, indices } = getSparseMatrix(f);
    const [sampleCount] = f.get("sample/ids").shape;
    const readCount = new Array(sampleCount).fill(0);
    const otuCount = new Array(sampleCount).fill(0);
    const sums = new Float64Array(sampleCount);
    for (let i = 0; i < data.length; i++) {
        const reads = data[i];
        if (reads > 0) {
            const sample = indices[i];
            readCount[sample] += reads;
            otuCount[sample]++;
            sums[sample] += reads * Math.log(reads);
        }
    }
    // The same as -sum(p * ln(p)) with p = reads / total, but needs only one pass. Rounding can
    // make it just below 0 when there is only one OTU
    const shannon = readCount.map((total, i) => total > 0 ? Math.max(0, Math.log(total) - sums[i] / total) : null);
    return { readCount, otuCount, shannon };
})

export const MAX_RAREFACTION_CURVES = 200;

/**
 * Rarefaction curves of one sample, or without a sampleIndex of up to MAX_RAREFACTION_CURVES samples:
 * evenly spread from the one with the fewest to the one with the most reads. Samples without reads are
 * left out. There are no curves if any of the counts is not a whole number, as in relative abundances.
 */
export const getRarefactionCurves = async (hdf5file, sampleIndex) => withHDF5file(hdf5file, "r", (f) => {
    const { data, indices } = getSparseMatrix(f);
    const [sampleCount] = f.get("sample/ids").shape;
    const totals = new Float64Array(sampleCount);
    for (let i = 0; i < data.length; i++) {
        if (!Number.isInteger(data[i])) {
            return { wholeNumbers: false, sampleCount: 0, curves: [] };
        }
        totals[indices[i]] += data[i];
    }
    const withReads = Array.from(totals.keys()).filter(i => totals[i] > 0).sort((a, b) => totals[a] - totals[b]);
    let selected = withReads;
    if (sampleIndex !== undefined) {
        selected = withReads.filter(i => i === sampleIndex);
    } else if (withReads.length > MAX_RAREFACTION_CURVES) {
        const step = (withReads.length - 1) / (MAX_RAREFACTION_CURVES - 1);
        selected = Array.from({ length: MAX_RAREFACTION_CURVES }, (_, i) => withReads[Math.round(i * step)]);
    }
    const counts = new Map(selected.map(i => [i, []]));
    for (let i = 0; i < data.length; i++) {
        if (data[i] > 0) {
            counts.get(indices[i])?.push(data[i]);
        }
    }
    return {
        wholeNumbers: true,
        sampleCount: withReads.length,
        curves: selected.map(i => ({ sampleIndex: i, ...getRarefactionCurve(counts.get(i)) }))
    };
})

export const MAX_ACCUMULATION_GROUPS = 30;

/**
 * Species accumulation curves: one for all samples, or one for each value of a sample metadata column.
 * Samples without reads or without a value are left out, and counted in missing. Returns null if there
 * is no such column, or if it has more than MAX_ACCUMULATION_GROUPS values.
 */
export const getAccumulationCurves = async (hdf5file, column) => withHDF5file(hdf5file, "r", (f) => {
    const [sampleCount] = f.get("sample/ids").shape;
    let names = new Array(sampleCount).fill("");
    if (column !== undefined) {
        const values = f.get(`sample/metadata/${toHDF5name(column)}`)?.to_array?.();
        if (!values) {
            return null;
        }
        names = values.map(value => value === null || Number.isNaN(value) || `${value}`.trim() === "" ? null : `${value}`);
    }
    const matrix = getSparseMatrix(f);
    const hasReads = new Uint8Array(sampleCount);
    matrix.data.forEach((reads, i) => {
        if (reads > 0) {
            hasReads[matrix.indices[i]] = 1;
        }
    });
    const groups = new Map();
    const groupOfSample = names.map((name, i) => {
        if (name === null || !hasReads[i]) {
            return null;
        }
        if (!groups.has(name)) {
            groups.set(name, { name, sampleCount: 0, otusByOccupancy: new Map(), occupancy: 0 });
        }
        const group = groups.get(name);
        group.sampleCount++;
        return group;
    });
    if (groups.size > MAX_ACCUMULATION_GROUPS) {
        return null;
    }
    const all = [...groups.values()];
    const finishOtu = () => all.forEach(group => {
        if (group.occupancy > 0) {
            group.otusByOccupancy.set(group.occupancy, (group.otusByOccupancy.get(group.occupancy) || 0) + 1);
            group.occupancy = 0;
        }
    });
    let currentOtu;
    forEachValue(matrix, (otu, sample, reads) => {
        if (otu !== currentOtu) {
            finishOtu();
            currentOtu = otu;
        }
        if (reads > 0 && groupOfSample[sample]) {
            groupOfSample[sample].occupancy++;
        }
    });
    finishOtu();
    return {
        missing: groupOfSample.filter(group => group === null).length,
        curves: all.map(({ name, sampleCount, otusByOccupancy }) => ({ name, sampleCount, ...getAccumulationCurve(otusByOccupancy, sampleCount) }))
    };
})

export const getMetrics = async (hdf5file, processFn = (progress, total, message, summary) => {}, skipSimiliarityPlots = false) => {
    try {
        console.log(`Getting metrics for ${hdf5file}`)
        return await withHDF5file(hdf5file, "r", (f) => {
        let sampleIds;
        let sparseMatrix;
        let jaccard;
        let brayCurtis;
        let temporalScope;
        let geographicScope;
        let taxonomicScope;
        let sequenceLength;
        if(!skipSimiliarityPlots){
            console.log("Generating similarity plots")
              try {
                sampleIds = getSampleIds(f);
                console.log(`Sample ids: ${sampleIds.length}`)
            } catch (error) {
                console.log("Not able to get sample ids")
                console.log(error)
            }
            try {
                sparseMatrix = getSparseMatrix(f);
                console.log(`Sparse matrix: ${sparseMatrix.data.length} values`)
            } catch (error) {
                console.log("Not able to get sparse matrix")
                console.log(error)
            }
            try {
                ({ jaccard, brayCurtis } = getSimilarityPlots(sparseMatrix, sampleIds, processFn))
            } catch (error) {
                console.log("Not able to generate similarity plots")
                console.log(error)
            }
        } else {
            console.log("Skipping similarity plots")
            jaccard = null;
            brayCurtis = null;
        }
        

        try {
            console.log("Generating temporal scope")
            temporalScope = getTemporalScope(f);
        } catch (error) {
            console.log("Not able to generate temporalScope")
            console.log(error)
        }

        try {
            console.log("Generating geographic scope")
            geographicScope = getGeographicScope(f)
        } catch (error) {
            console.log("Not able to generate geographicScope")
            console.log(error)
        }

        try {
            console.log("Generating taxonomic scope")
            taxonomicScope = getTaxonomicScope(f)

        } catch (error) {
            console.log("Not able to generate taxonomicScope")
            console.log(error)
        }
        console.log("getTotalReads")
        const totalReads= getTotalReads(f);
        console.log("getOtuCountPrSample")
        const otuCountPrSample = getOtuCountPrSample(f);
         console.log("getReadSumPrSample")
        const readSumPrSample = getReadSumPrSample(f);
        try {
            console.log("getDNAsequenceLength")
            sequenceLength = getDNAsequenceLength(f);
        } catch (error) {
            console.log("Not able to generate sequenceLength")
            console.log(error)
        }
        console.log("getSampleCountPrOtu")
        const sampleCountPrOtu = getSampleCountPrOtu(f);
        console.log("Generating metrics object")
        const metrics =  {
           
            totalReads,
            otuCountPrSample,
            readSumPrSample,
            sequenceLength,
            sampleCountPrOtu
        }
        if(metrics?.sampleCountPrOtu?.singletonsTotal){
            metrics.singletonsTotal = metrics?.sampleCountPrOtu?.singletonsTotal
        }
        if(jaccard){
            metrics.jaccard = jaccard
        }
        if(brayCurtis){
            metrics.brayCurtis = brayCurtis
        }
        if(geographicScope){
            metrics.geographicScope = geographicScope
        }
        if(temporalScope){
            metrics.temporalScope = temporalScope
        }
        if(taxonomicScope){
            metrics.taxonomicScope = taxonomicScope
        }
        

       return metrics
        })
    } catch (error) {
        console.log(error)
        throw error
    }
}

