// The line endings csv-parse would otherwise detect by itself. That detection runs for every
// character until the first line break, which is slow on tables with a very long header line.
export const RECORD_DELIMITERS = ['\r\n', '\n', '\r'];
