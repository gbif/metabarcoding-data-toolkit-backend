/** Applies the matrix contract to the implementation MDT uses. */
import '../helpers/env.js';

import { Biom } from '../../util/biom.js';
import { runMatrixContract } from './matrix-contract.js';

runMatrixContract('util/biom.js', (spec) => new Biom({
    id: spec.id,
    type: spec.type,
    matrix_type: spec.matrix_type,
    matrix_element_type: spec.matrix_element_type,
    comment: spec.comment,
    // copied, so a test that mutates its matrix cannot affect the next one
    rows: spec.rows.map(r => ({ ...r, metadata: { ...r.metadata } })),
    columns: spec.columns.map(c => ({ ...c, metadata: { ...c.metadata } })),
    shape: [spec.rows.length, spec.columns.length],
    data: spec.data.map(entry => [...entry]),
}));
