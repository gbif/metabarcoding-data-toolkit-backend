import { Biom } from '../util/biom.js'
import {getTaxonomyArray} from '../util/index.js'
import {forEachValue, getSparseMatrix, toHDF5name, withHDF5file} from '../util/hdf5.js'
const generatedByString = "GBIF Metabarcoding Data Toolkit";
const MAX_FIXED_STRING_LENGTH = 1024

const addGroupMetadataFromJson = (f, biom) => {

    try {
        const comment = biom.comment
        if(comment){
            const parsed = JSON.parse(comment)
            // If one of observatiopn or sample is present, there is some group metadata to be added to the file
            if(parsed?.defaultValues?.observation){
                const json = JSON.stringify(parsed?.defaultValues?.observation);
               // f.get("observation/group-metadata").create_dataset('default_values', json, null, `S${json.length}`) 
                f.get("observation/group-metadata").create_dataset({name: 'default_values', data: [json], dtype: `S${Buffer.byteLength(json)}`})
                f.get("observation/group-metadata/default_values").create_attribute('data_type', "json", null, 'S4')
                  //.create_attribute('defaultValues', JSON.stringify(parsed?.defaultValues?.observation), null, 'S')
            }
            if(parsed?.defaultValues?.sample){
                const json = JSON.stringify(parsed?.defaultValues?.sample)
               // f.get("sample/group-metadata").create_dataset('default_values',  json, null, `S${json.length}`) 
                f.get("sample/group-metadata").create_dataset({name: 'default_values', data: [json], dtype: `S${Buffer.byteLength(json)}`}) 
                f.get("sample/group-metadata/default_values").create_attribute('data_type', "json", null, 'S4')
               // f.get("sample/group-metadata").create_attribute('defaultValues', JSON.stringify(parsed?.defaultValues?.sample), null, 'S')
            }

        }
    } catch (error) {
        console.log("error adding group-metadata")
        console.log(error)
    }
}

// These need to be on every sample, to calculate the temporal and geographic scope
const DEFAULTS_ON_SAMPLES = {eventDate: 'S', decimalLatitude: 'd', decimalLongitude: 'd'}

const fillInDefaultValues = (f, biom) => {

    try {
        const defaults = (biom.comment && JSON.parse(biom.comment)?.defaultValues?.sample) || {};
        const metadata = f.get('sample/metadata');
        const existing = metadata.keys();
        Object.keys(DEFAULTS_ON_SAMPLES).filter(name => Object.hasOwn(defaults, name) && !existing.includes(name)).forEach(name => {
            metadata.create_dataset({name, data: new Array(biom.columns.length).fill(defaults[name]), shape: [biom.columns.length], dtype: DEFAULTS_ON_SAMPLES[name]})
        })
    } catch (error) {
        console.log(error)
    }
   
}

/** Where each row (idx 0) or column (idx 1) starts in the sorted matrix, also those without any values */
const getIndptr = (sparseMatrix, idx, size) => {
    const indptr = new Array(size + 1).fill(0);
    sparseMatrix.forEach(entry => { indptr[entry[idx] + 1]++ });
    for (let i = 0; i < size; i++) {
        indptr[i + 1] += indptr[i];
    }
    return indptr;
}

const isBlank = data => data === undefined || data === null || (typeof data === 'string' && data.trim() === '') || Number.isNaN(data)

// What people write in number columns when there is no number. May be followed by a reason, as in
// "missing: control sample"
const MISSING_VALUE = /^(na|n\/a|nan|null|none|nd|n\.d\.|unknown|missing|restricted access|not (applicable|available|collected|determined|measured|provided|recorded))(:.*)?$/i
const isMissingValue = data => typeof data === 'string' && MISSING_VALUE.test(data.trim())

// Number(true) is 1, but true is not a number
const isNumber = data => ['number', 'string'].includes(typeof data) && !isNaN(Number(data))

const toText = data => {
    if(isBlank(data)){
        return ""
    }
    if(data instanceof Date){
        return data.toISOString().split("T")[0]
    }
    return typeof data === 'object' && !Array.isArray(data) ? JSON.stringify(data) : data.toString()
}

/**
 * A column is stored as numbers if all its values are, apart from those that are blank or say that
 * the value is missing. Otherwise all of it is text.
 */
const getTypeAndValues = (values, key) => {
    const shape = [values.length];
    const present = values.filter(v => !isBlank(v));
    const numbers = present.filter(isNumber);
    // "NA" can be an id, and "007" is not the same id as "7"
    const allNumbers = key === 'id'
        ? numbers.length === present.length && numbers.every(v => String(Number(v)) === String(v))
        : numbers.length === present.length || (numbers.length > 0 && present.every(v => isNumber(v) || isMissingValue(v)));
    if(allNumbers){
        return { type: 'd', values: values.map(v => isBlank(v) || !isNumber(v) ? NaN : Number(v)), shape }
    }

    const text = values.map(toText);
    // use variable length string for the sequence
    if(key === "DNA_sequence"){
        return { type: 'S', values: text, shape }
    }
    // in bytes, as letters outside ASCII take more than one
    const length = text.reduce((max, v) => Math.max(max, Buffer.byteLength(v)), 1);
    // Skip columns with strings longer than MAX_FIXED_STRING_LENGTH, and report to the user which columns have been skipped.
    if(length > MAX_FIXED_STRING_LENGTH){
        throw `Tried to create a ${length} length string for ${key}. We only support fixed strings up to ${MAX_FIXED_STRING_LENGTH}. The field ${key} is skipped in the hdf5 file`
    }
    return { type: `S${length}`, values: text, shape }
}

const addColumn = (group, key, data) => {
    const { type, values, shape } = getTypeAndValues(data, key);
    if(!group.create_dataset({name: toHDF5name(key), data: values, shape, dtype: type})){
        throw `The field ${key} could not be written to the hdf5 file`
    }
}

export const writeHDF5 = async (biom, hdf5file) => {
    const errors = []
    let columnOrientedSparseMatrix = [...biom.data].sort((a, b) => {
        return a[1] - b[1]
    })
    let rowOrientedSparseMatrix =  [...biom.data].sort((a, b) => {
        return a[0] - b[0]
    })
    try {
      await withHDF5file(hdf5file, "w", (f) => {

        /**
         * 
         * id                   : <string or null> a field that can be used to id a table (or null)
         *   type                 : <string> Table type (a controlled vocabulary)
                           Acceptable values:
                            "OTU table"
                            "Pathway table"
                            "Function table"
                            "Ortholog table"
                            "Gene table"
                            "Metabolite table"
                            "Taxon table"
         * format-url           : <url> A string with a static URL providing format details
         * format-version       : <tuple> The version of the current biom format, major and minor
         * generated-by         : <string> Package and revision that built the table
         * creation-date        : <datetime> Date the table was built (ISO 8601 format)
         * shape                : <list of ints>, the number of rows and number of columns in data
         * nnz                  : <int> The number of non-zero elements in the table
         */

        f.get("/").create_attribute('id', biom.id || "No Table ID", null, 'S')
        f.get("/").create_attribute('type', biom.type || "OTU table", null, 'S')
        f.get("/").create_attribute('format', "biom-", null, 'S')
        f.get("/").create_attribute('format-url', "http://biom-format.org", null, 'S')
        f.get("/").create_attribute('format-version', [2, 1], [2], 'i')
        f.get("/").create_attribute('generated-by', generatedByString, null, 'S')
        f.get("/").create_attribute('creation-date', new Date().toISOString().split("Z")[0], null, 'S')
        f.get("/").create_attribute('shape', [biom.rows.length, biom.columns.length], [2], 'i')
        f.get("/").create_attribute('nnz', biom.nnz || biom.data.length, null, 'i')

        f.create_group('observation'); // The HDF5 group that contains observation specific information and an observation oriented view of the data
        f.create_group('observation/matrix'); //  The HDF5 group that contains matrix data oriented for observation-wise operations (e.g., in compressed sparse row format)
        f.create_group('observation/metadata'); // The HDF5 group that contains observation specific metadata information
        f.create_group('observation/group-metadata');  // The HDF5 group that contains observation specific group metadata information (e.g., phylogenetic tree)
        f.create_group('sample') // The HDF5 group that contains sample specific information and a sample oriented data oriented view of the data
        f.create_group('sample/matrix') // The HDF5 group that contains sample specific information and a sample oriented data oriented view of the data
        f.create_group('sample/metadata') // The HDF5 group that contains matrix data oriented for sample-wise operations (e.g., in compressed sparse column format)
        f.create_group('sample/group-metadata') // The HDF5 group that contains sample specific metadata information

        addGroupMetadataFromJson(f, biom)

        const rowIds = getTypeAndValues(biom.rows.map(r => r.id), 'id')
        // console.log(rowIds)
       // f.get("observation").create_dataset("ids", rowIds.values, rowIds.shape, rowIds.type); //  <string> or <variable length string> A (N,) dataset of the observation IDs, where N is the total number of IDs
        f.get("observation").create_dataset({name:"ids", data: rowIds.values, shape: rowIds.shape, dtype: rowIds.type}); //  <string> or <variable length string> A (N,) dataset of the observation IDs, where N is the total number of IDs

       // f.get("observation/matrix").create_dataset("data", biom.data.map((d) => d[2]), null, 'f'); // <float64> A (nnz,) dataset containing the actual matrix data
        f.get("observation/matrix").create_dataset({name:"data", data: rowOrientedSparseMatrix.map((d) => d[2]), dtype: 'f'}); // <float64> A (nnz,) dataset containing the actual matrix data
       // f.get("observation/matrix").create_dataset("indices", biom.data.map((d) => d[1]), null, 'i'); // <int32> A (nnz,) dataset containing the column indices (e.g., maps into samples/ids)
        f.get("observation/matrix").create_dataset({name: "indices", data: rowOrientedSparseMatrix.map((d) => d[1]), dtype: 'i'}); // <int32> A (nnz,) dataset containing the column indices (e.g., maps into samples/ids)
        //f.get("observation/matrix").create_dataset("indptr", getIndptr(biom.data, 0, biom.rows.length), null, 'i'); // <int32> A (M+1,) dataset containing the compressed row offsets
        f.get("observation/matrix").create_dataset({name: "indptr", data: getIndptr(rowOrientedSparseMatrix, 0, biom.rows.length), dtype: 'i'}); // <int32> A (M+1,) dataset containing the compressed row offsets

        const sampleIds = getTypeAndValues(biom.columns.map(c => c.id), 'id')
        // console.log(sampleIds)
       // f.get("sample").create_dataset("ids", sampleIds.values, sampleIds.shape, sampleIds.type); //  <string> or <variable length string> A (N,) dataset of the observation IDs, where N is the total number of IDs
       f.get("sample").create_dataset({name: "ids", data: sampleIds.values, shape: sampleIds.shape, dtype: sampleIds.type}); //  <string> or <variable length string> A (N,) dataset of the observation IDs, where N is the total number of IDs

       // f.get("sample/matrix").create_dataset("data", columnOrientedSparseMatrix.map((d) => d[2]), null, 'f'); // <float64> A (nnz,) dataset containing the actual matrix data
        f.get("sample/matrix").create_dataset({name: "data",data: columnOrientedSparseMatrix.map((d) => d[2]), dtype: 'f'}); // <float64> A (nnz,) dataset containing the actual matrix data
 
      // f.get("sample/matrix").create_dataset("indices", columnOrientedSparseMatrix.map((d) => d[0]), null, 'i'); // <int32> A (nnz,) dataset containing the row indices (e.g., maps into observation/ids)
      f.get("sample/matrix").create_dataset({name: "indices", data: columnOrientedSparseMatrix.map((d) => d[0]), dtype: 'i'}); // <int32> A (nnz,) dataset containing the row indices (e.g., maps into observation/ids)
  
      //f.get("sample/matrix").create_dataset("indptr", getIndptr(columnOrientedSparseMatrix, 1, biom.columns.length), null, 'i'); // <int32> A (M+1,) dataset containing the compressed row offsets
      f.get("sample/matrix").create_dataset({name: "indptr", data: getIndptr(columnOrientedSparseMatrix, 1, biom.columns.length), dtype: 'i'}); // <int32> A (M+1,) dataset containing the compressed row offsets

        // TODO Skip columns with strings longer than 1024 and report to the user which columns have been skipped
        
        const addColumns = (group, elements, keys) => keys.forEach(key => {
            try {
                addColumn(group, key, elements.map(e => e.metadata[key]))
            } catch (error) {
                console.log(error)
                // sent on as JSON, where an Error has no content
                errors.push(error?.message ?? error)
            }
        })
        addColumns(f.get('sample/metadata'), biom.columns, Object.keys(biom.columns[0].metadata))
        addColumns(f.get('observation/metadata'), biom.rows, Object.keys(biom.rows[0].metadata).filter(k => k !== 'taxonomy'))

            try {
                const taxonomy =  biom.rows.map(getTaxonomyArray);
                f.get('observation/metadata').create_dataset({name: "taxonomy", data: taxonomy.flat(), dtype: 'S', shape: [taxonomy.length, taxonomy[0].length]})

            } catch (error) {
                console.log("Error adding taxonomy to hdf5")
                console.log(error)
            }
            
            fillInDefaultValues(f, biom)

      })
        return { errors: errors}

    } catch (error) {
        console.log(error)
        errors.push(error?.message ?? error)
        return {errors}
    }

}

/**
 * Returns a Biom object with the ids and the OTU table. The metadata in the file is left out: it
 * takes most of the time to read, and is replaced by that from the taxonomy and sample files.
 */
export const readHDF5 = async (hdf5file) => withHDF5file(hdf5file, "r", (f) => {
    const observationIds = f.get("observation/ids").to_array()
    const sampleIds = f.get("sample/ids").to_array()
    const data = []
    forEachValue(getSparseMatrix(f), (row, column, value) => { data.push([row, column, value]) })

    const attribute = (name, fallback) => f.attrs[name]?.value || fallback
    return new Biom({
        id: attribute("id", "No Table ID"),
        format: attribute("format", "Biological Observation Matrix 1.0.0"),
        format_url: attribute("format_url", "http://biom-format.org/documentation/format_versions/biom-1.0.html"),
        type: attribute("type", "OTU table"),
        date: new Date().toISOString(),
        generated_by: generatedByString,
        rows: observationIds.map(id => ({ id, metadata: {} })),
        columns: sampleIds.map(id => ({ id, metadata: {} })),
        matrix_type: 'sparse',
        shape: [observationIds.length, sampleIds.length],
        data
    })
})

export const readHDF5data = async (hdf5file, paths) => {
    try {
        return await withHDF5file(hdf5file, "r", (f) =>
            Object.fromEntries(paths.map(path => [path, f.get(path)?.to_array()])))
    } catch (error) {
        console.log(`readHDF5data  error`)
        console.log(error)
        return null
    } 
}
