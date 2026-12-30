import '../helpers/env.js';

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { Biom } from '../../util/biom.js';
import { writeBiom } from '../../converters/biom.js';

const elements = (...ids) => ids.map(id => ({ id, metadata: {} }));

test('metadata is kept as it is given', () => {
    const metadata = { depth: '1.10', catalogNumber: '12345678901234567890', count: '0', name: 'null', list: '[1,2]', height: 3 };
    const biom = new Biom({ rows: [{ id: 'r1', metadata: { ...metadata } }] });
    assert.deepEqual(biom.rows[0].metadata, metadata);
});

test('missing metadata becomes an empty object', () => {
    assert.deepEqual(new Biom({ rows: [{ id: 'r1' }] }).rows[0].metadata, {});
});

test('any id can be used once', () => {
    assert.equal(new Biom({ rows: elements('constructor', 'toString') }).rows.length, 2);
    assert.throws(() => new Biom({ rows: elements('r1', 'r1') }), /duplicate row id: r1/);
    assert.throws(() => new Biom({ columns: [{ metadata: {} }] }), /every column has to have an id/);
});

test('data and shape have to fit the rows and columns', () => {
    const table = { rows: elements('r1'), columns: elements('c1') };
    for (const entry of [[1, 0, 5], [0, 1, 5], [-1, 0, 5], [0, 0.5, 5]]) {
        assert.throws(() => new Biom({ ...table, data: [entry] }), /is outside/);
    }
    assert.throws(() => new Biom({ ...table, shape: [2, 1] }), /the shape is 2 x 1/);
    assert.throws(() => new Biom({ ...table, matrix_type: 'dense' }), /not supported/);
});

test('a written table can be read again, also when it is empty', async () => {
    const file = path.join(process.env.MDT_DATA_DIR, 'data.biom.json');
    const tables = [
        { id: 'full', comment: '{"a":1}', rows: elements('r1', 'r2'), columns: elements('c1'), data: [[0, 0, 5], [1, 0, 7]] },
        { id: 'empty' },
    ];
    for (const table of tables) {
        const biom = new Biom(table);
        await writeBiom(biom, file);
        const written = JSON.parse(fs.readFileSync(file, 'utf8'));
        assert.deepEqual(written, { ...biom, shape: biom.shape });
        assert.deepEqual(new Biom(written).data, biom.data);
    }
});
