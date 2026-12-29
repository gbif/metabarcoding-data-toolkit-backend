/**
 * Line endings in uploaded text files.
 *
 * The parser is given the line endings to look for rather than detecting them from the first line,
 * so any of the three ends a record, also when a file mixes them. A lone \r inside an unquoted value
 * therefore ends the record too: the file is rejected, not read with shifted values.
 */
import '../helpers/env.js';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

import streamReader from '../../util/streamReader.js';
import { readTsvHeaders } from '../../util/filesAndDirectories.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdt-line-endings-'));
test.after(() => fs.rmSync(dir, { recursive: true }));

const write = (content) => {
    const file = path.join(dir, `${Math.random().toString(36).slice(2)}.tsv`);
    fs.writeFileSync(file, content);
    return file;
};

const EXPECTED = [{ id: 'S1', country: 'DK' }, { id: 'S2', country: 'NO' }];

for (const [name, content] of [
    ['\\n', 'id\tcountry\nS1\tDK\nS2\tNO\n'],
    ['\\r\\n', 'id\tcountry\r\nS1\tDK\r\nS2\tNO\r\n'],
    ['\\r', 'id\tcountry\rS1\tDK\rS2\tNO\r'],
    ['\\n then \\r\\n', 'id\tcountry\nS1\tDK\r\nS2\tNO\r\n'],
    ['\\r\\n then \\n', 'id\tcountry\r\nS1\tDK\nS2\tNO\n'],
]) {
    test(`reads a file with ${name} line endings`, async () => {
        const file = write(content);
        assert.deepEqual(await readTsvHeaders(file), ['id', 'country']);
        assert.deepEqual(await streamReader.readMetaData(file), EXPECTED);
    });
}

test('a \\r\\n split between two reads of the file ends one record, not two', async () => {
    const chunk = 64 * 1024; // what fs.createReadStream reads at a time
    const head = 'id\tcountry\r\nS1\t';
    const long = 'x'.repeat(chunk - head.length - 1);
    const file = write(`${head}${long}\r\nS2\tNO\r\n`);
    assert.equal(fs.readFileSync(file)[chunk - 1], 13);
    assert.deepEqual(await streamReader.readMetaData(file), [{ id: 'S1', country: long }, { id: 'S2', country: 'NO' }]);
});

test('a lone \\r is kept in a quoted value and rejected in an unquoted one', async () => {
    assert.deepEqual(await streamReader.readMetaData(write('id\tcountry\nS1\t"D\rK"\n')), [{ id: 'S1', country: 'D\rK' }]);
    await assert.rejects(streamReader.readMetaData(write('id\tcountry\nS1\tD\rK\n')), { code: 'CSV_RECORD_INCONSISTENT_COLUMNS' });
});
