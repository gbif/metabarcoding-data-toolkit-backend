/**
 * The behavioural contract of MDT's matrix abstraction.
 *
 * That abstraction is `Biom` in util/biom.js. This is what the rest of the application needs from
 * it, so that another implementation either passes or fails.
 *
 * Every assertion here was derived from an actual call site. What MDT uses, and nothing more:
 *
 *   properties   rows, columns, data, comment, shape, nnz, type, id
 *   methods      getColumnEntries(index), getColumnSums(), setColumnMetadata(field, values), transpose()
 */
import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * A deliberately asymmetric 3 x 2 matrix: a different row and column count so a transpose is
 * detectable, a zero in each orientation so dense expansion is exercised, and distinct values
 * so a misordered result cannot coincidentally pass.
 *
 *          c1   c2
 *    r1     5    0
 *    r2     0    7
 *    r3     3    9
 */
export const FIXTURE = {
    id: 'contract-fixture',
    type: 'OTU table',
    matrix_type: 'sparse',
    matrix_element_type: 'int',
    comment: JSON.stringify({ defaultValues: { sample: { target_gene: 'COI' } } }),
    rows: [
        { id: 'r1', metadata: { scientificName: 'Taxon one' } },
        { id: 'r2', metadata: { scientificName: 'Taxon two' } },
        { id: 'r3', metadata: { scientificName: 'Taxon three' } },
    ],
    columns: [
        { id: 'c1', metadata: { eventDate: '2020-01-01' } },
        { id: 'c2', metadata: { eventDate: '2020-01-02' } },
    ],
    // row-major, which is itself part of the contract - see below
    data: [[0, 0, 5], [1, 1, 7], [2, 0, 3], [2, 1, 9]],
};

const ENTRIES = { c1: [[0, 5], [2, 3]], c2: [[1, 7], [2, 9]] };
const COLUMN_SUMS = { c1: 8, c2: 16 };
const TOTAL = 24;

/**
 * Runs the contract against an implementation.
 *
 * @param {string} name   how the implementation is described in test output
 * @param {Function} create  given a spec shaped like FIXTURE, returns an instance
 */
export const runMatrixContract = (name, create) => {

    test(`matrix contract: ${name}`, async (t) => {

        await t.test('REQUIRED rows and columns keep their order and ids', () => {
            const m = create(FIXTURE);
            assert.deepEqual(m.rows.map(r => r.id), ['r1', 'r2', 'r3']);
            assert.deepEqual(m.columns.map(c => c.id), ['c1', 'c2']);
        });

        await t.test('REQUIRED row and column metadata survives construction', () => {
            // converters/dwc.js and dwcdp.js read every Darwin Core term out of these objects,
            // so losing or renaming a key silently empties a column of the archive.
            const m = create(FIXTURE);
            assert.equal(m.rows[0].metadata.scientificName, 'Taxon one');
            assert.equal(m.columns[1].metadata.eventDate, '2020-01-02');
        });

        await t.test('REQUIRED shape is [rows, columns]', () => {
            const m = create(FIXTURE);
            assert.deepEqual([...m.shape], [3, 2]);
        });

        await t.test('REQUIRED nnz counts the non-zero entries', () => {
            const m = create(FIXTURE);
            assert.equal(m.nnz, 4);
        });

        await t.test('REQUIRED id, type and comment are carried through', () => {
            // comment is not decoration: it is the channel the per-dataset defaultValues travel
            // on, because BIOM 1.0 has nowhere else to put group metadata. Drop it and every
            // dataset loses its target_gene, primers and environmental terms.
            const m = create(FIXTURE);
            assert.equal(m.id, FIXTURE.id);
            assert.equal(m.type, FIXTURE.type);
            assert.deepEqual(JSON.parse(m.comment), JSON.parse(FIXTURE.comment));
        });

        await t.test('REQUIRED getColumnEntries returns what is in a column, in row order', () => {
            const m = create(FIXTURE);
            m.columns.forEach((c, i) => assert.deepEqual(m.getColumnEntries(i), ENTRIES[c.id], c.id));

            const shuffled = create({ ...FIXTURE, data: FIXTURE.data.toReversed() });
            shuffled.columns.forEach((c, i) => assert.deepEqual(shuffled.getColumnEntries(i), ENTRIES[c.id], c.id));
        });

        await t.test('REQUIRED data is a list of [rowIndex, columnIndex, value] triplets', () => {
            const m = create(FIXTURE);
            assert.equal(m.data.length, 4);
            for (const entry of m.data) {
                assert.equal(entry.length, 3);
                const [row, column, value] = entry;
                assert.ok(Number.isInteger(row) && row >= 0 && row < 3, `row index ${row}`);
                assert.ok(Number.isInteger(column) && column >= 0 && column < 2, `column index ${column}`);
                assert.ok(Number.isFinite(Number(value)), `value ${value}`);
            }
        });

        await t.test('REQUIRED data is ordered row-major', () => {
            // An undocumented assumption with teeth: the planned single-pass rewrite of the
            // per-column scan relies on row-major order to recompute taxon strings only when the
            // row changes. A column-major implementation would silently make that wrong rather
            // than slow.
            const m = create(FIXTURE);
            const rowIndices = m.data.map(([row]) => row);
            assert.deepEqual(rowIndices, [...rowIndices].sort((a, b) => a - b),
                'row indices should be non-decreasing');
        });

        await t.test('REQUIRED getColumnSums returns the total of each column', () => {
            const m = create(FIXTURE);
            assert.deepEqual(m.getColumnSums(), [COLUMN_SUMS.c1, COLUMN_SUMS.c2]);
        });

        await t.test('REQUIRED setColumnMetadata sets a field positionally', () => {
            // How readCount reaches the columns. The values array is positional by column index,
            // and must not disturb metadata already present.
            const m = create(FIXTURE);
            m.setColumnMetadata('readCount', [COLUMN_SUMS.c1, COLUMN_SUMS.c2]);
            assert.equal(m.columns[0].metadata.readCount, 8);
            assert.equal(m.columns[1].metadata.readCount, 16);
            assert.equal(m.columns[0].metadata.eventDate, '2020-01-01',
                'existing metadata should be untouched');
        });

        await t.test('REQUIRED transpose swaps the axes and preserves every value', () => {
            // toBiom transposes whenever the OTU table arrives with taxa as columns, so that
            // samples are always stored as columns. Every value must survive the flip.
            const m = create(FIXTURE);
            m.getColumnEntries(0); // the order is remembered, and has to be forgotten again
            m.transpose();

            assert.deepEqual([...m.shape], [2, 3], 'shape should be swapped');
            assert.deepEqual(m.rows.map(r => r.id), ['c1', 'c2']);
            assert.deepEqual(m.columns.map(c => c.id), ['r1', 'r2', 'r3']);
            assert.equal(m.nnz, 4, 'no entry should be lost or invented');

            // reading along the other axis now
            assert.deepEqual(m.getColumnEntries(0), [[0, 5]]);
            assert.deepEqual(m.getColumnEntries(2), [[0, 3], [1, 9]]);

            const total = m.data.reduce((sum, [, , value]) => sum + Number(value), 0);
            assert.equal(total, TOTAL, 'the sum must be invariant under transpose');
        });

        await t.test('REQUIRED transpose carries the metadata with its axis', () => {
            const m = create(FIXTURE);
            m.transpose();
            assert.equal(m.rows[0].metadata.eventDate, '2020-01-01',
                'what were column metadata are now row metadata');
            assert.equal(m.columns[0].metadata.scientificName, 'Taxon one');
        });
    });
};
