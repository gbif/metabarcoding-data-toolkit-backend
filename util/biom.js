/** Checks that every element has an id of its own, and gives it a metadata object if it has none */
const checkElements = (elements, name) => {
    const ids = new Set();
    for (const element of elements) {
        if (element?.id === undefined) {
            throw new TypeError(`every ${name} has to have an id`);
        }
        if (ids.has(element.id)) {
            throw new Error(`duplicate ${name} id: ${element.id}`);
        }
        ids.add(element.id);
        if (!element.metadata || Array.isArray(element.metadata)) {
            element.metadata = {};
        }
    }
}

const checkData = (data, [rowCount, columnCount]) => {
    for (const [row, column] of data) {
        if (!Number.isInteger(row) || !Number.isInteger(column) || row < 0 || column < 0 || row >= rowCount || column >= columnCount) {
            throw new Error(`data at row ${row}, column ${column} is outside the ${rowCount} rows and ${columnCount} columns`);
        }
    }
}

/**
 * An OTU table with metadata, with the fields of the BIOM 1.0 format.
 *
 * rows and columns are lists of {id, metadata}, and data a list of [row index, column index, value]
 * with the values that are not 0. Metadata is kept as it is given.
 */
export class Biom {
    // The positions in data sorted by column, then row, and where each column starts. Made when needed.
    #byColumn = null;

    constructor({
        id = null,
        format = "Biological Observation Matrix 1.0.0",
        format_url = "http://biom-format.org",
        type = "OTU table",
        generated_by = "GBIF Metabarcoding Data Toolkit",
        date = new Date().toISOString(),
        rows = [],
        columns = [],
        matrix_type = "sparse",
        matrix_element_type = "float",
        shape = null,
        data = [],
        comment = null
    } = {}) {
        if (matrix_type !== "sparse") {
            throw new Error(`matrix_type ${matrix_type} is not supported, only sparse`);
        }
        checkElements(rows, "row");
        checkElements(columns, "column");
        if (shape && (shape[0] !== rows.length || shape[1] !== columns.length)) {
            throw new Error(`the shape is ${shape.join(" x ")}, but there are ${rows.length} rows and ${columns.length} columns`);
        }
        checkData(data, [rows.length, columns.length]);
        Object.assign(this, { id, format, format_url, type, generated_by, date, rows, columns, matrix_type, matrix_element_type, data, comment });
    }

    get shape() {
        return [this.rows.length, this.columns.length];
    }

    get nnz() {
        return this.data.length;
    }

    #indexByColumn() {
        const { data } = this;
        // Counting sort by row, and then by column, which keeps the order of the rows
        const sort = (positions, axis, size) => {
            const starts = new Uint32Array(size + 1);
            data.forEach(entry => { starts[entry[axis] + 1]++ });
            for (let i = 0; i < size; i++) {
                starts[i + 1] += starts[i];
            }
            const next = starts.slice();
            const sorted = new Uint32Array(data.length);
            positions.forEach(position => { sorted[next[data[position][axis]]++] = position });
            return { sorted, starts };
        }
        const [rowCount, columnCount] = this.shape;
        const { sorted } = sort(Uint32Array.from(data, (entry, i) => i), 0, rowCount);
        this.#byColumn = sort(sorted, 1, columnCount);
    }

    /** The [row index, value] of what is in a column, in the order of the rows */
    getColumnEntries(columnIndex) {
        if (!this.#byColumn) {
            this.#indexByColumn();
        }
        const { sorted, starts } = this.#byColumn;
        return Array.from(sorted.subarray(starts[columnIndex], starts[columnIndex + 1]), position => {
            const [row, , value] = this.data[position];
            return [row, value];
        });
    }

    /** The sum of the values in each column */
    getColumnSums() {
        const sums = new Array(this.columns.length).fill(0);
        for (const [, column, value] of this.data) {
            sums[column] += Number(value);
        }
        return sums;
    }

    /** Sets a metadata field on every column, from a list with a value per column */
    setColumnMetadata(field, values) {
        if (values.length !== this.columns.length) {
            throw new Error(`there are ${values.length} values for ${this.columns.length} columns`);
        }
        this.columns.forEach((column, i) => { column.metadata[field] = values[i] });
    }

    /** Swaps rows and columns */
    transpose() {
        [this.rows, this.columns] = [this.columns, this.rows];
        this.data = this.data.map(([row, column, value]) => [column, row, value]);
        this.#byColumn = null;
    }
}
