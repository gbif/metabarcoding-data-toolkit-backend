/**
 * The HDF5 (BIOM 2.1) file: what is written has to be what is read back, for the values that used
 * to be changed on the way.
 */
import '../helpers/env.js';

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { readHDF5, writeHDF5 } from '../../converters/hdf5.js';
import { withHDF5file } from '../../util/hdf5.js';
import {
    getAccumulationCurves, getMetrics, getRarefactionCurves, getSampleCountPrOtu, getSampleDiversity, getSampleIndicesForOtu, getSampleMetadataColumn, getSampleMetadataTypes,
    getMostCommonTaxa, getSamples, getSamplesForGeoJson, getSampleTaxonomy, getTaxaPrSample
} from '../../metrics/index.js';

let directory;
let file;
before(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mdt-hdf5-'));
    file = path.join(directory, 'test.h5');
});
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const DIAGONAL = [[0, 0, 5], [1, 1, 7], [2, 2, 9]];

/** Writes a dataset with three OTUs and three samples, and returns the errors */
const write = async ({ samples = [{}, {}, {}], otus = [{}, {}, {}], data = DIAGONAL, defaults } = {}) => {
    const element = (prefix) => (metadata, i) => ({ id: metadata.id ?? `${prefix}${i}`, metadata: { id: `${prefix}${i}`, ...metadata } });
    const { errors } = await writeHDF5({
        rows: otus.map(element('otu')),
        columns: samples.map(element('sample')),
        data,
        comment: defaults && JSON.stringify({ defaultValues: { sample: defaults } })
    }, file);
    return errors;
};
const read = (name) => withHDF5file(file, 'r', f => {
    const dataset = f.get(name);
    return dataset && Array.from(dataset.to_array());
});
/** Writes a sample column with these values, and reads it again */
const roundTrip = async (values) => {
    assert.deepEqual(await write({ samples: values.map(value => ({ value })) }), []);
    return getSampleMetadataColumn(file, 'value');
};

test('text with letters outside ASCII is not cut off', async () => {
    const values = ['Køge Bugt æøå', '200 µL', 'Мертва деревина'];
    assert.deepEqual(await roundTrip(values), values);

    await write({ defaults: { locality: 'Færøerne' } });
    const [json] = await read('sample/group-metadata/default_values');
    assert.deepEqual(JSON.parse(json), { locality: 'Færøerne' });
});

test('blank values in a number column are not numbers', async () => {
    assert.deepEqual(await roundTrip([null, undefined, 2]), [NaN, NaN, 2]);
    assert.deepEqual(await roundTrip(['1.5', ' ', 0]), [1.5, NaN, 0]);
});

test('the type of a column does not depend on the order of its values', async (t) => {
    for (const [name, values, expected] of [
        ['words for missing values', ['not applicable', '7.5', 3], ['NaN', '7.5', '3']],
        ['a missing value with a reason', ['missing: control sample', 1, 2], ['NaN', '1', '2']],
        ['other text', ['below detection', '7.5', 3], ['below detection', '7.5', '3']]
    ]) {
        await t.test(name, async () => {
            assert.deepEqual((await roundTrip(values)).map(String), expected);
            assert.deepEqual((await roundTrip(values.toReversed())).map(String), expected.toReversed());
        });
    }
});

test('text columns keep words for missing values, and booleans are text', async () => {
    assert.deepEqual(await roundTrip(['missing', 'forest', null]), ['missing', 'forest', '']);
    assert.deepEqual(await roundTrip([true, false, true]), ['true', 'false', 'true']);
});

test('ids are kept as they are', async () => {
    await write({ samples: [{ id: '007' }, { id: '8' }, { id: 'NA' }] });
    assert.deepEqual(await read('sample/ids'), ['007', '8', 'NA']);
    await write({ samples: [{ id: '007' }, { id: '8' }, { id: '9' }] });
    assert.deepEqual(await read('sample/ids'), ['007', '8', '9']);
});

test('columns can have slashes and dots in their name', async () => {
    const errors = await write({ samples: [1.8, 1.9, 2].map(v => ({ 'A260/280': v, 'Process.ID': v })) });
    assert.deepEqual(errors, []);
    assert.deepEqual((await getSamples(file))['A260/280'], [1.8, 1.9, 2]);
    assert.deepEqual((await getSamples(file))['Process.ID'], [1.8, 1.9, 2]);
    assert.deepEqual(await getSampleMetadataColumn(file, 'A260/280'), [1.8, 1.9, 2]);
    assert.ok((await getSampleMetadataTypes(file)).some(({ key }) => key === 'A260/280'));
});

test('a column that is too long is reported as text', async () => {
    const [error] = await write({ samples: [{ note: 'x'.repeat(2000) }, {}, {}] });
    assert.match(error, /The field note is skipped/);
});

test('default values do not replace a column of the dataset', async () => {
    const eventDate = ['2020-01-01', '2020-01-02', '2020-01-03'];
    await write({ samples: eventDate.map(d => ({ eventDate: d })), defaults: { eventDate: '1999-01-01', decimalLatitude: 55 } });
    assert.deepEqual(await getSampleMetadataColumn(file, 'eventDate'), eventDate);
    assert.deepEqual(await getSampleMetadataColumn(file, 'decimalLatitude'), [55, 55, 55]);
});

test('OTUs and samples without reads keep their place', async (t) => {
    for (const [name, data, indptr] of [
        ['first', [[1, 1, 5], [2, 2, 7]], [0, 0, 1, 2]],
        ['middle', [[0, 0, 5], [2, 2, 7]], [0, 1, 1, 2]],
        ['last', [[0, 0, 5], [1, 1, 7]], [0, 1, 2, 2]]
    ]) {
        await t.test(name, async () => {
            await write({ data, otus: ['a', 'b', 'c'].map(kingdom => ({ kingdom })) });
            assert.deepEqual(await read('observation/matrix/indptr'), indptr);
            assert.deepEqual(await read('sample/matrix/indptr'), indptr);
            assert.deepEqual((await readHDF5(file)).data, data);
            for (const [otu, sample, readCount] of data) {
                const [asv] = await getSampleTaxonomy(file, sample);
                assert.deepEqual([asv.id, asv.kingdom, asv.readCount], [`otu${otu}`, 'abc'[otu], readCount]);
                assert.deepEqual(await getSampleIndicesForOtu(file, otu), [sample]);
            }
        });
    }
    assert.deepEqual(await getSampleIndicesForOtu(file, 3), []);
});

test('OTUs that are in one sample only are not listed as least frequent', async () => {
    const counts = (data) => write({ data }).then(() => withHDF5file(file, 'r', getSampleCountPrOtu));
    const singletons = await counts(DIAGONAL);
    assert.deepEqual([singletons.leastFrequent.length, singletons.singletonsTotal], [0, 3]);
    const { leastFrequent } = await counts([[0, 0, 1], [0, 1, 1], [0, 2, 1], [1, 0, 1], [1, 1, 1], [2, 2, 1]]);
    assert.deepEqual(leastFrequent.map(({ id, val }) => [id, val]), [['otu0', 3], ['otu1', 2]]);
});

test('a dataset without dates, coordinates and sequences has metrics, and no scope', async () => {
    await write({ samples: [5, 7, 9].map(readCount => ({ readCount })) });
    const metrics = await getMetrics(file, () => {}, true);
    assert.equal(metrics.totalReads, 21);
    assert.equal(metrics.temporalScope, undefined);
    assert.equal(metrics.geographicScope, undefined);
    assert.equal(metrics.sequenceLength, undefined);
});

test('the file is closed when a column is not there', async () => {
    await write();
    await assert.rejects(getSamplesForGeoJson(file));
    // a file that is still open cannot be written
    assert.deepEqual(await write(), []);
});

test('diversity of samples', async () => {
    // four OTUs with as many reads, one OTU, two OTUs with 1 and 3 reads, and no reads
    const data = [[0, 0, 5], [1, 0, 5], [2, 0, 5], [3, 0, 5], [0, 1, 9], [1, 2, 1], [2, 2, 3]];
    await write({ samples: [{}, {}, {}, {}], otus: [{}, {}, {}, {}], data });
    const { readCount, otuCount, shannon } = await getSampleDiversity(file);
    assert.deepEqual(readCount, [20, 9, 4, 0]);
    assert.deepEqual(otuCount, [4, 1, 2, 0]);
    const expected = [Math.log(4), 0, -(0.25 * Math.log(0.25) + 0.75 * Math.log(0.75))];
    expected.forEach((value, i) => assert.ok(Math.abs(shannon[i] - value) < 1e-9, `sample ${i}: ${shannon[i]}`));
    assert.equal(shannon[3], null);
});

test('rarefaction curves', async () => {
    const data = [[0, 0, 5], [1, 0, 1], [0, 1, 3], [2, 1, 4]];
    await write({ data });
    const { wholeNumbers, sampleCount, curves } = await getRarefactionCurves(file);
    assert.equal(wholeNumbers, true);
    assert.equal(sampleCount, 2);
    // from the fewest to the most reads, without the sample that has none
    assert.deepEqual(curves.map(c => [c.sampleIndex, c.reads.at(-1), c.otus.at(-1)]), [[0, 6, 2], [1, 7, 2]]);
    assert.deepEqual((await getRarefactionCurves(file, 1)).curves, [curves[1]]);
    assert.deepEqual((await getRarefactionCurves(file, 2)).curves, []);

    await write({ data: [[0, 0, 0.5], [1, 0, 0.25]] });
    assert.deepEqual(await getRarefactionCurves(file), { wholeNumbers: false, sampleCount: 0, curves: [] });
});

test('there are at most 200 rarefaction curves', async () => {
    const samples = Array.from({ length: 250 }, () => ({}));
    await write({ samples, data: samples.map((_, i) => [0, i, i + 1]) });
    const { sampleCount, curves } = await getRarefactionCurves(file);
    assert.equal(sampleCount, 250);
    assert.equal(new Set(curves.map(c => c.sampleIndex)).size, 200);
    assert.deepEqual([curves[0].sampleIndex, curves.at(-1).sampleIndex], [0, 249]);
});

test('accumulation curves', async () => {
    // otu0 is in samples 0, 1 and 2, otu1 in 0 and otu2 in 2. Sample 3 has no reads, and 4 no habitat
    const data = [[0, 0, 5], [0, 1, 1], [0, 2, 3], [1, 0, 2], [2, 2, 4], [2, 4, 1]];
    const samples = ['forest', 'forest', 'meadow', 'meadow', ''].map(habitat => ({ 'habitat/type': habitat }));
    await write({ samples, data });

    const all = await getAccumulationCurves(file);
    assert.equal(all.missing, 1);
    assert.deepEqual(all.curves.map(c => c.sampleCount), [4]);
    // the mean number of OTUs in one sample: 2, 1, 2 and 1
    assert.deepEqual([all.curves[0].samples[0], all.curves[0].otus[0]], [1, 1.5]);
    assert.deepEqual([all.curves[0].samples.at(-1), all.curves[0].otus.at(-1)], [4, 3]);

    assert.deepEqual(await getAccumulationCurves(file, 'habitat/type'), {
        missing: 2,
        curves: [
            { name: 'forest', sampleCount: 2, samples: [1, 2], otus: [1.5, 2] },
            { name: 'meadow', sampleCount: 1, samples: [1], otus: [2] }
        ]
    });
    assert.equal(await getAccumulationCurves(file, 'no such column'), null);
});

test('samples cannot be grouped by a column with more than 30 values', async () => {
    const samples = Array.from({ length: 31 }, (_, i) => ({ site: `site ${i}` }));
    await write({ samples, data: samples.map((_, i) => [0, i, 1]) });
    assert.equal(await getAccumulationCurves(file, 'site'), null);
    assert.equal((await getAccumulationCurves(file)).curves[0].sampleCount, 31);
});

test('the taxa of the samples are added up for the barplot', async () => {
    const otus = [{ class: 'Aves' }, { class: 'Aves' }, { class: 'Mammalia' }, {}];
    await write({ otus, data: [[0, 0, 5], [0, 2, 1], [1, 0, 2], [2, 2, 20], [3, 2, 4]] });

    assert.deepEqual(await getTaxaPrSample(file, 'class', true), {
        taxa: [{ name: 'Mammalia', values: [0, 0, 20] }, { name: 'Aves', values: [7, 0, 1] }],
        other: null,
        notClassified: [0, 0, 4]
    });
    assert.deepEqual(await getTaxaPrSample(file, 'class', false), {
        taxa: [{ name: 'Aves', values: [2, 0, 1] }, { name: 'Mammalia', values: [0, 0, 1] }],
        other: null,
        notClassified: [0, 0, 1]
    });
    // there is no column for the order
    assert.deepEqual(await getTaxaPrSample(file, 'order', true), { taxa: [], other: null, notClassified: [7, 0, 25] });

    const { class: classes, order } = await getMostCommonTaxa(file);
    assert.deepEqual([classes, order], [['Aves', 'Mammalia'], []]);
});

test('taxa after the ten most common are shown together', async () => {
    const otus = Array.from({ length: 12 }, (_, i) => ({ genus: `genus ${i}` }));
    await write({ otus, data: otus.map((_, i) => [i, i % 3, 100 - i]) });
    const { taxa, other, notClassified } = await getTaxaPrSample(file, 'genus', true);
    assert.deepEqual(taxa.map(taxon => taxon.name), otus.slice(0, 10).map(otu => otu.genus));
    assert.deepEqual([other, notClassified], [[0, 90, 89], null]);
});
