let h5wasm;

export const loadH5wasm = async () => {
    if (!h5wasm) {
        h5wasm = await import("h5wasm/node");
    }
    await h5wasm.ready;
    return h5wasm;
}

/** Opens the file, and closes it again whatever happens: a file left open stays open until the server stops. */
export const withHDF5file = async (path, mode, fn) => {
    const { File } = await loadH5wasm();
    const f = new File(path, mode);
    try {
        return await fn(f);
    } finally {
        f.close();
    }
}

// "/" separates groups in HDF5 paths, so it cannot be part of a name. This is how the biom-format
// package writes it.
const SLASH = "@@SLASH@@";
export const toHDF5name = (column) => column.replaceAll("/", SLASH);
export const fromHDF5name = (name) => name.replaceAll(SLASH, "/");

/** Calls fn with the row, the column and the value of everything in a table of compressed sparse rows. */
export const forEachValue = ({ data, indices, indptr }, fn) => {
    for (let row = 0; row < indptr.length - 1; row++) {
        for (let i = indptr[row]; i < indptr[row + 1]; i++) {
            fn(row, indices[i], data[i]);
        }
    }
}

// 64 bit integers are read as BigInt, which cannot be mixed with numbers
const readNumbers = (f, path) => {
    const { value } = f.get(path);
    return typeof value[0] === 'bigint' ? Float64Array.from(value, Number) : value;
}

// The OTU table as compressed sparse rows, one row per OTU
export const getSparseMatrix = (f) => ({
    data: readNumbers(f, "observation/matrix/data"),
    indices: readNumbers(f, "observation/matrix/indices"),
    indptr: readNumbers(f, "observation/matrix/indptr")
})
