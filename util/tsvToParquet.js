import { DuckDBInstance as Database } from '@duckdb/node-api';

// The types a column can be detected as. TIMESTAMPTZ is left out on purpose: it drops the offset a
// date was given with and can move it to another day, so those dates are kept as text, as written.
const COLUMN_TYPES = ['BOOLEAN', 'BIGINT', 'HUGEINT', 'DOUBLE', 'TIME', 'DATE', 'TIMESTAMP', 'VARCHAR'];

export const tsvToParquet = async (input, output) => {
    const db = await Database.create(":memory:");
    const con = await db.connect();
    await con.run(`COPY (SELECT * FROM read_csv($input, auto_type_candidates = [${COLUMN_TYPES.map(t => `'${t}'`).join(', ')}])) TO $output (FORMAT parquet, COMPRESSION zstd, COMPRESSION_LEVEL 3);`, {input, output});
}

export default tsvToParquet;

