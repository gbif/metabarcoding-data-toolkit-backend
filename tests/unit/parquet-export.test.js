/**
 * The parquet version of a DwC-DP.
 *
 * Dates given with a time zone stay as they were written: as timestamps they lose their offset and
 * can end up on another day. The export is done when every table is written, and fails if one fails.
 */
import '../helpers/env.js';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DuckDBInstance } from '@duckdb/node-api';

import { dwcdpParquet } from '../../converters/dwcdpparquet.js';

const TABLES = ['nucleotide-analysis', 'event', 'nucleotide-sequence', 'identification', 'molecular-protocol', 'event-assertion'];
const MAPPING = { measurements: { ph: {} } };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mdt-parquet-'));
test.after(() => fs.rmSync(root, { recursive: true }));

const stage = (tables = {}) => {
    const dir = fs.mkdtempSync(path.join(root, 'dataset-'));
    fs.mkdirSync(path.join(dir, 'dwc-dp', 'data'), { recursive: true });
    for (const table of TABLES) {
        if (tables[table] !== null) {
            fs.writeFileSync(path.join(dir, 'dwc-dp', 'data', `${table}.tsv`), tables[table] || 'id\tvalue\n1\ta\n');
        }
    }
    fs.writeFileSync(path.join(dir, 'dwc-dp', 'eml.xml'), '<eml/>');
    fs.writeFileSync(path.join(dir, 'dwc-dp', 'datapackage.json'), JSON.stringify({ resources: [] }));
    return dir;
};

const read = async (dir, table, sql) => {
    const con = await (await DuckDBInstance.create(':memory:')).connect();
    return (await con.runAndReadAll(`SELECT ${sql} FROM read_parquet('${dir}/parquet/data/${table}.parquet')`)).getRowsJson();
};

for (const [date, type] of [
    ['2021-05-03T23:30:00-05:00', 'VARCHAR'],
    ['2021-09-14T23:45-04:00', 'VARCHAR'],
    ['2021-05-03T10:00:00Z', 'VARCHAR'],
    ['2021-05-03', 'DATE'],
]) {
    test(`eventDate ${date} is written as ${type}`, async () => {
        const dir = stage({ event: `event_pk\teventDate\nS1\t${date}\n` });
        await dwcdpParquet(dir, MAPPING);
        assert.deepEqual(await read(dir, 'event', 'typeof(eventDate), eventDate::VARCHAR'), [[type, date]]);
    });
}

test('every table is complete when the export is done', async () => {
    const dir = stage({ 'nucleotide-analysis': `id\tvalue\n${Array.from({ length: 50000 }, (_, i) => `${i}\tx${i}\n`).join('')}` });
    await dwcdpParquet(dir, MAPPING);
    for (const table of TABLES) {
        assert.deepEqual(await read(dir, table, 'count(*)'), [[table === 'nucleotide-analysis' ? '50000' : '1']], table);
    }
});

test('the export fails when a table cannot be converted', async () => {
    await assert.rejects(dwcdpParquet(stage({ 'nucleotide-sequence': null }), MAPPING), /nucleotide-sequence\.tsv/);
});
