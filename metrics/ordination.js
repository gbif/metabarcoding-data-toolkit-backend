/**
 * Jaccard and Bray-Curtis distances between all pairs of samples, both from 0 (identical) to 1
 * (nothing in common), as square matrices stored row by row.
 *
 * Takes the OTU table as compressed sparse rows: the entries of OTU i are at indptr[i] to
 * indptr[i + 1] in indices (the sample) and data (the read count). Two samples only affect each
 * other's distance through the OTUs they share, so only those are visited.
 */
export const getDistanceMatrices = ({ indptr, indices, data }, sampleCount, processFn = () => {}) => {
    const n = sampleCount;
    const otuCount = indptr.length - 1;

    const readCounts = new Float64Array(n);
    for (let k = 0; k < data.length; k++) {
        readCounts[indices[k]] += data[k];
    }

    // Use relative abundance see https://github.com/gbif/edna-tool-ui/issues/104
    // Scale abundances, see https://github.com/gbif/edna-tool-ui/issues/2#issuecomment-1717637957
    const abundances = new Float64Array(data.length);
    const abundanceSums = new Float64Array(n);
    const otuCounts = new Float64Array(n);
    for (let k = 0; k < data.length; k++) {
        if (data[k] > 0) {
            const sample = indices[k];
            abundances[k] = Math.pow((data[k] / readCounts[sample]) * 100, 1 / 4);
            abundanceSums[sample] += abundances[k];
            otuCounts[sample]++;
        }
    }

    // For each pair: the number of shared OTUs, and the sum of the smaller of the two abundances.
    // Samples can come in any order within an OTU, so a pair may be split over [a, b] and [b, a].
    const jaccard = new Float64Array(n * n);
    const brayCurtis = new Float64Array(n * n);
    const progressInterval = Math.ceil(otuCount / 100);
    for (let otu = 0; otu < otuCount; otu++) {
        if (otu % progressInterval === 0) {
            processFn(otu, otuCount, 'Calculating Jaccard and Bray-Curtis distances');
        }
        for (let a = indptr[otu]; a < indptr[otu + 1]; a++) {
            const abundanceA = abundances[a];
            if (abundanceA === 0) {
                continue;
            }
            const row = indices[a] * n;
            for (let b = indptr[otu]; b < a; b++) {
                const abundanceB = abundances[b];
                if (abundanceB !== 0) {
                    jaccard[row + indices[b]]++;
                    brayCurtis[row + indices[b]] += abundanceA < abundanceB ? abundanceA : abundanceB;
                }
            }
        }
    }

    for (let i = 0; i < n; i++) {
        for (let j = 0; j < i; j++) {
            const ij = i * n + j;
            const ji = j * n + i;
            const shared = jaccard[ij] + jaccard[ji];
            const union = otuCounts[i] + otuCounts[j] - shared;
            jaccard[ij] = jaccard[ji] = union > 0 ? 1 - shared / union : 0;

            // sum(|a - b|) / sum(a + b) is the same as 1 - 2 * sum(min(a, b)) / sum(a + b)
            const sharedAbundance = brayCurtis[ij] + brayCurtis[ji];
            const total = abundanceSums[i] + abundanceSums[j];
            brayCurtis[ij] = brayCurtis[ji] = total > 0 ? Math.max(0, 1 - (2 * sharedAbundance) / total) : 0;
        }
    }
    processFn(otuCount, otuCount, 'Calculating Jaccard and Bray-Curtis distances');

    return { jaccard, brayCurtis };
};

const dot = (a, b) => {
    let sum = 0;
    for (let i = 0; i < a.length; i++) {
        sum += a[i] * b[i];
    }
    return sum;
};

const addScaled = (target, source, factor) => {
    for (let i = 0; i < target.length; i++) {
        target[i] += factor * source[i];
    }
};

const centre = (v) => {
    let sum = 0;
    for (let i = 0; i < v.length; i++) {
        sum += v[i];
    }
    const mean = sum / v.length;
    for (let i = 0; i < v.length; i++) {
        v[i] -= mean;
    }
    return v;
};

/** Eigenvalues and eigenvectors (as rows) of a small symmetric matrix, by Jacobi rotations. */
const eigenSmall = (matrix) => {
    const n = matrix.length;
    const A = matrix.map(row => Float64Array.from(row));
    const vectors = A.map((_, i) => new Float64Array(n).fill(1, i, i + 1));
    for (let sweep = 0; sweep < 50; sweep++) {
        let off = 0;
        let diagonal = 0;
        for (let p = 0; p < n; p++) {
            diagonal += A[p][p] ** 2;
            for (let q = p + 1; q < n; q++) {
                off += A[p][q] ** 2;
            }
        }
        if (off <= 1e-32 * diagonal) {
            break;
        }
        for (let p = 0; p < n; p++) {
            for (let q = p + 1; q < n; q++) {
                if (A[p][q] === 0) {
                    continue;
                }
                const theta = (A[q][q] - A[p][p]) / (2 * A[p][q]);
                const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.hypot(theta, 1));
                const c = 1 / Math.hypot(t, 1);
                const s = t * c;
                for (let k = 0; k < n; k++) {
                    const kp = A[k][p];
                    const kq = A[k][q];
                    A[k][p] = c * kp - s * kq;
                    A[k][q] = s * kp + c * kq;
                }
                for (const M of [A, vectors]) {
                    for (let k = 0; k < n; k++) {
                        const pk = M[p][k];
                        const qk = M[q][k];
                        M[p][k] = c * pk - s * qk;
                        M[q][k] = s * pk + c * qk;
                    }
                }
            }
        }
    }
    return { values: A.map((row, i) => row[i]), vectors };
};

/**
 * Classic multidimensional scaling: the points in a few dimensions whose distances best match the
 * given ones. The coordinates come from the largest positive eigenvalues of the double centred
 * matrix of squared distances. A negative one stands for no real distance and is never an axis.
 *
 * Only the axes asked for are calculated (block Krylov method), which takes a small number of
 * multiplications with the matrix. The block has a vector per axis, so that axes with the same
 * eigenvalue are all found. Overwrites distances, which can be too large to hold twice.
 */
export const classicMDS = (distances, n, dimensions = 2) => {
    const points = Array.from({ length: n }, () => new Array(dimensions).fill(0));
    const matrix = distances;
    for (let i = 0; i < matrix.length; i++) {
        matrix[i] *= -0.5 * matrix[i];
    }
    // centring the vector before and after is the same as double centring the matrix
    const multiply = (v) => centre(Float64Array.from(points, (_, i) => dot(matrix.subarray(i * n, i * n + n), v)));

    // Orthonormal basis, and the matrix multiplied by each vector in it
    const basis = [];
    const images = [];
    const extend = (candidates) => {
        const added = [];
        for (const v of candidates) {
            const before = Math.sqrt(dot(v, v));
            for (let pass = 0; pass < 2; pass++) {
                basis.forEach(b => addScaled(v, b, -dot(v, b)));
            }
            const length = Math.sqrt(dot(v, v));
            // otherwise the basis already covers this direction
            if (length > 1e-10 * before) {
                const unit = v.map(x => x / length);
                basis.push(unit);
                added.push(unit);
            }
        }
        return added;
    };

    // Fixed pseudo random start, so that the same dataset always gives the same plot
    let seed = 1;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
    let block = extend(Array.from({ length: dimensions }, () => centre(Float64Array.from({ length: n }, random))));

    // Samples with little in common give many axes of nearly the same importance. Those take the most
    // rounds to tell apart, so the check, which gets slower with each round, is made ever less often.
    const MAX_BASIS = 200;
    const PRECISION = 1e-9;
    let nextCheck = 5;
    let axes = [];
    for (let round = 1; block.length > 0; round++) {
        const products = block.map(multiply);
        images.push(...products);
        const next = basis.length < MAX_BASIS ? extend(products.map(v => v.slice())) : [];

        if (next.length === 0 || round === nextCheck) {
            nextCheck = Math.ceil(nextCheck * 1.5);
            const small = images.map(image => images.map((_, j) => dot(basis[j], image)));
            const { values, vectors } = eigenSmall(small);
            axes = values.map((value, i) => ({ value, vector: vectors[i] }))
                .sort((a, b) => b.value - a.value)
                .slice(0, dimensions)
                .map(({ value, vector }) => {
                    const axis = new Float64Array(n);
                    const residual = new Float64Array(n);
                    images.forEach((image, i) => {
                        addScaled(axis, basis[i], vector[i]);
                        addScaled(residual, image, vector[i]);
                    });
                    addScaled(residual, axis, -value);
                    return { value, axis, error: Math.sqrt(dot(residual, residual)) };
                });
            if (axes.length === dimensions && axes.every(({ error }) => error <= PRECISION * Math.abs(axes[0].value))) {
                break;
            }
        }
        block = next;
    }

    axes.forEach(({ value, axis }, dimension) => {
        if (value <= 1e-12 * axes[0].value) {
            return;
        }
        // An axis can point either way. The sample furthest out is put on the positive side.
        const furthest = axis.reduce((max, x) => (Math.abs(x) > Math.abs(max) + 1e-9 ? x : max), 0);
        const scale = Math.sqrt(value) * (furthest < 0 ? -1 : 1);
        points.forEach((point, i) => { point[dimension] = axis[i] * scale; });
    });
    return points;
};

/** Coordinates for plotting the samples by how similar they are, by each of the two indexes. */
export const getSimilarityPlots = (sparseMatrix, sampleIds, processFn) => {
    const { jaccard, brayCurtis } = getDistanceMatrices(sparseMatrix, sampleIds.length, processFn);
    const plot = (distances) => classicMDS(distances, sampleIds.length)
        .map(([x, y], i) => ({ Sample: sampleIds[i], x, y }));
    return { jaccard: plot(jaccard), brayCurtis: plot(brayCurtis) };
};
