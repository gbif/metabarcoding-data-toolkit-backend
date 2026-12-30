import test from 'node:test';
import assert from 'node:assert/strict';

import { currentStep } from '../../util/jobStatus.js';

const pending = { name: 'writeBiom1', status: 'pending' };
const readData = status => ({ name: 'readData', status });

test('a waiting job is queued', () => {
    assert.equal(currentStep([{ status: 'queued' }, pending], true).status, 'queued');
});

test('a job is not finished between two steps', () => {
    assert.equal(currentStep([pending], true).status, 'processing');
    assert.deepEqual(currentStep([readData('finished'), pending], true), readData('processing'));
    assert.deepEqual(currentStep([readData('processing'), pending], true), readData('processing'));
});

test('a job that is done is finished, with the name of its last step', () => {
    assert.deepEqual(currentStep([readData('finished'), { status: 'finished' }], true), readData('finished'));
    assert.deepEqual(currentStep([readData('finished')], false), readData('finished'));
});

test('a failure is reported with its message', () => {
    assert.equal(currentStep([readData('failed')], false).status, 'failed');
    assert.equal(currentStep([readData('processing'), { status: 'failed', message: 'why' }], false).message, 'why');
});

test('a dataset where nothing has been run has no status', () => {
    assert.equal(currentStep([], false), null);
    assert.equal(currentStep(undefined, false), null);
});
