import test from 'node:test';
import assert from 'node:assert/strict';

import { getRarefactionCurve } from '../../metrics/rarefaction.js';

/** The same number, by drawing the reads one at a time instead of with factorials */
const expectedOtus = (counts, n) => {
    const total = counts.reduce((a, b) => a + b, 0);
    return counts.reduce((sum, count) => {
        let missed = 1;
        for (let i = 0; i < n; i++) {
            missed *= Math.max(0, total - count - i) / (total - i);
        }
        return sum + 1 - missed;
    }, 0);
};

test('the curve is the expected number of OTUs', () => {
    for (const counts of [[1], [5, 1], [10, 10, 10, 1, 1], [3000, 800, 255, 256, 257, 40, 2, 1, 1, 1], [120000, 30000, 12, 1]]) {
        const { reads, otus } = getRarefactionCurve(counts);
        const total = counts.reduce((a, b) => a + b, 0);
        assert.equal(reads[0], 1);
        assert.equal(otus[0], 1);
        assert.equal(reads.at(-1), total);
        assert.equal(otus.at(-1), counts.length);
        reads.forEach((n, i) => {
            assert.ok(Math.abs(otus[i] - expectedOtus(counts, n)) < 0.006, `${counts} at ${n} reads: ${otus[i]}`);
            assert.ok(i === 0 || (n > reads[i - 1] && otus[i] >= otus[i - 1]), 'the curve should not go down');
        });
    }
});

test('a sample without reads has no curve', () => {
    assert.deepEqual(getRarefactionCurve([]), { reads: [], otus: [] });
});
