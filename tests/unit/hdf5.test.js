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
    getMetrics, getSampleCountPrOtu, getSampleDiversity, getSampleIndicesForOtu, getSampleMetadataColumn, getSampleMetadataTypes,
    getSamples, getSamplesForGeoJson, getSampleTaxonomy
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
