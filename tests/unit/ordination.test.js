/**
 * The similarity plots: distances between samples, and the coordinates they are plotted at.
 *
 * Both indexes used to be passed on as similarities, so identical samples were plotted apart.
 */
import '../helpers/env.js';

import test from 'node:test';
import assert from 'node:assert/strict';

import { classicMDS, getDistanceMatrices, getSimilarityPlots } from '../../metrics/ordination.js';

/** Compressed sparse rows from a table with a row per OTU and a column per sample. */
const sparse = (table) => {
    const matrix = { indptr: [0], indices: [], data: [] };
    for (const row of table) {
        row.forEach((count, sample) => {
            if (count !== 0) {
                matrix.indices.push(sample);
                matrix.data.push(count);
            }
        });
        matrix.indptr.push(matrix.data.length);
    }
    return matrix;
};

const close = (actual, expected, message, tolerance = 1e-9) =>
    assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} is not ${expected}`);

const plotted = (points, i, j) => Math.hypot(points[i][0] - points[j][0], points[i][1] - points[j][1]);

/** The definitions, sample by sample over the whole table. */
const byDefinition = (table, i, j) => {
    const total = (s) => table.reduce((sum, row) => sum + row[s], 0);
    const abundance = (row, s) => (total(s) ? ((row[s] / total(s)) * 100) ** 0.25 : 0);
    let shared = 0, union = 0, difference = 0, sum = 0;
    for (const row of table) {
        shared += row[i] > 0 && row[j] > 0 ? 1 : 0;
        union += row[i] > 0 || row[j] > 0 ? 1 : 0;
        difference += Math.abs(abundance(row, i) - abundance(row, j));
        sum += abundance(row, i) + abundance(row, j);
    }
    return { jaccard: union ? 1 - shared / union : 0, brayCurtis: sum ? difference / sum : 0 };
};

test('distances of a hand-calculated example', () => {
    // samples 0 and 1 share one of three OTUs, at 50% of the reads in each
    const { jaccard, brayCurtis } = getDistanceMatrices(sparse([[5, 50], [5, 0], [0, 50]]), 2);
    assert.deepEqual([...jaccard].map(d => d.toFixed(6)), ['0.000000', '0.666667', '0.666667', '0.000000']);
    close(brayCurtis[1], 0.5, 'Bray-Curtis');
});

test('distances match the definitions, whatever the order of the samples within an OTU', () => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const n = 12;
    const table = Array.from({ length: 60 }, () => Array.from({ length: n }, () => (random() < 0.3 ? Math.ceil(random() * 500) : 0)));
    table[10].fill(0); // an OTU without reads
    table.forEach(row => { row[4] = 0; }); // a sample without reads
    const matrix = sparse(table);
    for (let otu = 0; otu < table.length; otu += 2) {
        const [from, to] = [matrix.indptr[otu], matrix.indptr[otu + 1]];
        matrix.indices.splice(from, to - from, ...matrix.indices.slice(from, to).reverse());
        matrix.data.splice(from, to - from, ...matrix.data.slice(from, to).reverse());
    }
    const distances = getDistanceMatrices(matrix, n);
    for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
            const expected = byDefinition(table, i, j);
            for (const index of ['jaccard', 'brayCurtis']) {
                close(distances[index][i * n + j], i === j ? 0 : expected[index], `${index} ${i},${j}`, 1e-12);
            }
        }
    }
});

test('identical samples are plotted on top of each other and different ones apart', () => {
    const A = [10, 10, 10, 0, 0];
    const B = [10, 0, 0, 10, 10];
    const table = A.map((_, otu) => [A[otu], A[otu], A[otu], B[otu], B[otu]]);
    const ids = ['A1', 'A2', 'A3', 'B1', 'B2'];
    const plots = getSimilarityPlots(sparse(table), ids);
    for (const [index, distance] of [['jaccard', 4 / 5], ['brayCurtis', 2 / 3]]) {
        assert.deepEqual(plots[index].map(p => p.Sample), ids);
        const points = plots[index].map(p => [p.x, p.y]);
        close(plotted(points, 0, 1), 0, `${index} A1-A2`);
        close(plotted(points, 0, 2), 0, `${index} A1-A3`);
        close(plotted(points, 3, 4), 0, `${index} B1-B2`);
        close(plotted(points, 0, 3), distance, `${index} A1-B1`);
    }
});

test('points in a plane get their distances back', () => {
    for (const n of [3, 4, 5, 40]) {
        const points = Array.from({ length: n }, (_, i) => [Math.cos(i * 2.4) * i, Math.sin(i * 2.4) * (i + 1) * 0.6]);
        const distances = new Float64Array(n * n);
        points.forEach((_, i) => points.forEach((__, j) => { distances[i * n + j] = plotted(points, i, j); }));
        const result = classicMDS(distances.slice(), n);
        for (let i = 0; i < n * n; i++) {
            close(plotted(result, Math.floor(i / n), i % n), distances[i], `${n} points, ${i}`, 1e-8);
        }
    }
});

test('both axes are used when samples have nothing in common', () => {
    // all distances are 1, so every axis is equally important
    for (const n of [3, 4, 30]) {
        const table = Array.from({ length: n }, (_, otu) => Array.from({ length: n }, (__, s) => (s === otu ? 5 : 0)));
        const { jaccard } = getSimilarityPlots(sparse(table), table.map((_, i) => `S${i}`));
        for (const axis of ['x', 'y']) {
            close(jaccard.reduce((sum, p) => sum + p[axis] ** 2, 0), 0.5, `${n} samples, ${axis}`);
        }
    }
});

test('an axis that stands for no real distance is not plotted', () => {
    // 0-1 and 1-2 are 1 apart but 0-2 is 4: no points can have these distances. The centred matrix
    // has the eigenvalues 8 and -7/3, and the second is no axis although it is far from zero.
    const points = classicMDS(Float64Array.of(0, 1, 4, 1, 0, 1, 4, 1, 0), 3);
    close(Math.abs(points[0][0] - points[2][0]), 4, 'first axis');
    assert.deepEqual(points.map(p => p[1]), [0, 0, 0]);
});

test('very small datasets', () => {
    assert.deepEqual(getSimilarityPlots(sparse([[3]]), ['S']).jaccard, [{ Sample: 'S', x: 0, y: 0 }]);
    assert.deepEqual(getSimilarityPlots(sparse([[3, 3]]), ['S', 'T']).brayCurtis,
        [{ Sample: 'S', x: 0, y: 0 }, { Sample: 'T', x: 0, y: 0 }]);
    const two = getSimilarityPlots(sparse([[3, 0], [0, 3]]), ['S', 'T']).jaccard;
    close(Math.abs(two[0].x - two[1].x), 1, 'two different samples');
});
