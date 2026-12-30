const MAX_STEPS = 40;

const SMALL = [0];
for (let n = 1; n < 256; n++) {
    SMALL.push(SMALL[n - 1] + Math.log(n));
}
/** ln(n!), from Stirling's series when n is not small. */
const lnFactorial = (n) => n < SMALL.length
    ? SMALL[n]
    : n * Math.log(n) - n + 0.5 * Math.log(2 * Math.PI * n) + 1 / (12 * n) - 1 / (360 * n ** 3);

/** The numbers of reads to calculate, from 1 to all of them. They are closer in the beginning, where the curve bends. */
const getSteps = (total) => {
    const steps = Array.from({ length: MAX_STEPS }, (_, i) => 1 + Math.round((total - 1) * (i / (MAX_STEPS - 1)) ** 2));
    return [...new Set(steps)];
}

/**
 * The number of OTUs to expect in a sample if it had fewer reads (Hurlbert 1971). An OTU is missed
 * with the probability that none of its reads are among the n that are drawn, without replacement:
 * C(total - count, n) / C(total, n).
 *
 * counts are the reads of each OTU in the sample, which have to be whole numbers.
 */
export const getRarefactionCurve = (counts) => {
    const total = counts.reduce((sum, count) => sum + count, 0);
    if (total === 0) {
        return { reads: [], otus: [] };
    }
    // Many OTUs have the same number of reads, and then also the same probability
    const otusByCount = new Map();
    counts.forEach(count => otusByCount.set(count, (otusByCount.get(count) || 0) + 1));
    const reads = getSteps(total);
    const otus = reads.map(n => {
        const lnAll = lnFactorial(total) - lnFactorial(total - n);
        let expected = 0;
        otusByCount.forEach((otuCount, count) => {
            const others = total - count;
            const missed = others < n ? 0 : Math.exp(lnFactorial(others) - lnFactorial(others - n) - lnAll);
            expected += otuCount * (1 - missed);
        });
        return Math.round(expected * 100) / 100;
    });
    return { reads, otus };
}
