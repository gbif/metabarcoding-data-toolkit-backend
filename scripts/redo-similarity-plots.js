/**
 * Recalculates the similarity plots (Jaccard and Bray-Curtis) of the datasets in an MDT data
 * directory, from the data.biom.h5 of each version of each dataset. Only the two plots in
 * metrics.json are replaced. Nothing is written without --write.
 *
 *   node scripts/redo-similarity-plots.js <data directory> [options]
 *
 *   --write            save the new plots (the first time, the old file is kept as metrics.json.bak)
 *   --dataset <id>     only this dataset, all versions of it (default: all datasets)
 *   --max-samples <n>  leave out versions with more samples than this (default 5000). The memory
 *                      needed is about 16 bytes x samples x samples: 0.4 GB for 5000, 1.6 GB for 10000.
 *   --add-missing      also make plots for versions that have none, because they were skipped
 *
 * Run it as the user that owns the files.
 */
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import h5wasm from 'h5wasm/node';
import { getSimilarityPlots } from '../metrics/ordination.js';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const BACKUP = 'metrics.json.bak';

const fail = (message) => {
    console.error(message);
    process.exit(1);
};

let args;
try {
    args = parseArgs({
        allowPositionals: true,
        options: {
            write: { type: 'boolean', default: false },
            dataset: { type: 'string' },
            'max-samples': { type: 'string', default: '5000' },
            'add-missing': { type: 'boolean', default: false },
        },
    });
} catch (error) {
    fail(error.message);
}
const { values: options, positionals } = args;
if (positionals.length !== 1) {
    fail('Usage: node scripts/redo-similarity-plots.js <data directory> [--write] [--dataset <id>] [--max-samples <n>] [--add-missing]');
}
const dataDirectory = path.resolve(positionals[0]);
const maxSamples = Number(options['max-samples']);
if (!Number.isInteger(maxSamples) || maxSamples < 1) {
    fail('--max-samples must be a whole number above 0');
}
if (!fs.existsSync(dataDirectory) || !fs.statSync(dataDirectory).isDirectory()) {
    fail(`Not a directory: ${dataDirectory}`);
}

const isDirectory = (p) => fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;

const datasets = options.dataset === undefined ? fs.readdirSync(dataDirectory).sort() : [options.dataset];
if (options.dataset !== undefined && !(UUID.test(options.dataset) && isDirectory(path.join(dataDirectory, options.dataset)))) {
    fail(`No dataset ${options.dataset} in ${dataDirectory}`);
}

await h5wasm.ready;

const modified = (p) => fs.statSync(p).mtimeMs;
const sampleIdsOf = (plot) => plot.map(point => point.Sample);

const readTable = (file) => {
    const f = new h5wasm.File(file, 'r');
    try {
        const sampleIds = f.get('sample/ids').to_array();
        if (sampleIds.length > maxSamples) {
            return { sampleIds };
        }
        const read = (name) => f.get(`observation/matrix/${name}`).value;
        return { sampleIds, matrix: { data: read('data'), indices: read('indices'), indptr: read('indptr') } };
    } finally {
        f.close();
    }
};

/** Writes next to the old file and swaps it in, so the server never reads half a file. */
const replaceMetrics = (directory, metrics) => {
    const file = path.join(directory, 'metrics.json');
    const { mode, uid, gid } = fs.statSync(file);
    const temporary = path.join(directory, `metrics.json.tmp-${process.pid}`);
    try {
        fs.writeFileSync(temporary, JSON.stringify(metrics, null, 2));
        fs.chmodSync(temporary, mode);
        if (process.getuid?.() === 0) {
            fs.chownSync(temporary, uid, gid);
        }
        const backup = path.join(directory, BACKUP);
        if (!fs.existsSync(backup)) {
            fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
            if (process.getuid?.() === 0) {
                fs.chownSync(backup, uid, gid);
            }
        }
        fs.renameSync(temporary, file);
    } finally {
        fs.rmSync(temporary, { force: true });
    }
};

/** Returns what was (or would be) done, and optionally a detail to print. */
const redo = (directory) => {
    const metricsFile = path.join(directory, 'metrics.json');
    const tableFile = path.join(directory, 'data.biom.h5');
    if (!fs.existsSync(metricsFile) || !fs.existsSync(tableFile)) {
        return ['not processed'];
    }
    const before = [modified(metricsFile), modified(tableFile)];
    const metrics = JSON.parse(fs.readFileSync(metricsFile, 'utf8'));
    const hasPlots = !!(metrics.jaccard && metrics.brayCurtis);
    if (!hasPlots && !options['add-missing']) {
        return ['no plots, left alone'];
    }
    const { sampleIds, matrix } = readTable(tableFile);
    if (!matrix) {
        return ['too many samples, left alone', `${sampleIds.length} samples`];
    }
    if (hasPlots && !isDeepStrictEqual(sampleIdsOf(metrics.jaccard), sampleIds)) {
        throw new Error('the samples in metrics.json and data.biom.h5 are not the same');
    }
    const plots = getSimilarityPlots(matrix, sampleIds);
    if (![...plots.jaccard, ...plots.brayCurtis].every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y))) {
        throw new Error('the calculation gave coordinates that are not numbers');
    }
    if (isDeepStrictEqual([metrics.jaccard, metrics.brayCurtis], [plots.jaccard, plots.brayCurtis])) {
        return ['already up to date'];
    }
    if (options.write) {
        if (!isDeepStrictEqual(before, [modified(metricsFile), modified(tableFile)])) {
            throw new Error('the dataset was changed meanwhile, run the script again when it is processed');
        }
        replaceMetrics(directory, { ...metrics, ...plots });
    }
    return [`${options.write ? '' : 'would be '}${hasPlots ? 'updated' : 'added'}`, `${sampleIds.length} samples`];
};

console.log(`${options.write ? 'Updating' : 'DRY RUN, nothing is written:'} ${dataDirectory}`);
const started = Date.now();
const counts = {};
const failures = [];
for (const id of datasets.filter(name => UUID.test(name) && isDirectory(path.join(dataDirectory, name)))) {
    const versions = fs.readdirSync(path.join(dataDirectory, id)).filter(name => /^\d+$/.test(name)).sort((a, b) => a - b);
    for (const version of versions) {
        const directory = path.join(dataDirectory, id, version);
        if (!isDirectory(directory)) {
            continue;
        }
        let result, detail;
        const start = Date.now();
        try {
            [result, detail] = redo(directory);
        } catch (error) {
            [result, detail] = ['failed', error.message];
            failures.push(`${id}/${version}: ${error.message}`);
        }
        counts[result] = (counts[result] || 0) + 1;
        if (result !== 'not processed') {
            console.log(`${id}/${version}  ${result}${detail ? ` (${detail}, ${Date.now() - start} ms)` : ''}`);
        }
    }
}

console.log(`\nDone in ${((Date.now() - started) / 1000).toFixed(1)} s`);
Object.entries(counts).forEach(([result, count]) => console.log(`  ${count} ${result}`));
if (failures.length > 0) {
    console.log(`\nFailed:\n  ${failures.join('\n  ')}`);
    process.exitCode = 1;
}
if (!options.write && Object.keys(counts).some(result => result.startsWith('would be'))) {
    console.log('\nRun again with --write to save the new plots.');
}
