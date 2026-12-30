// Where a job is, for the *-status endpoints: one entry from its step list, or null when nothing
// has been run. The list also holds entries without a name: { status: 'queued' } before the job
// starts, and a closing { status: 'finished' } or { status: 'failed' }.
export const currentStep = (steps, running) => {
    const started = (steps || []).filter(s => s?.status && s.status !== 'pending');
    const last = started[started.length - 1];
    if (!last) {
        return running ? { status: 'processing' } : null
    }
    if (!last.name) {
        return last.status === 'finished' ? { ...started.findLast(s => s.name), ...last } : last
    }
    // Between two steps the latest one is finished but the job is not, and a client waiting for
    // "finished" would move on too early
    return running && last.status === 'finished' ? { ...last, status: 'processing' } : last
}
