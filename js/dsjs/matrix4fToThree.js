import * as THREE from 'three';

/**
 * Convert a game {@link dsector.Matrix4f} (column-major, Java convention) to a
 * {@link THREE.Matrix4} (column-major, Three.js convention).
 *
 * `Matrix4f` stores elements as `element[col][row]`.
 * `THREE.Matrix4.set()` takes arguments in row-major order:
 *   `set(m00, m01, m02, m03,  m10, m11, ...)`
 *
 * So row i, column j of the logical matrix is `element[j][i]`.
 *
 * @example
 * import { matrix4fToThree } from './matrix4fToThree.js';
 * const threeMatrix = matrix4fToThree(positionedModel.rotation);
 * object3D.matrix.copy(threeMatrix);
 *
 * @param {dsector.Matrix4f} m4f - The source matrix. Must be non-null and have a
 *   4×4 `element[col][row]` array. The input is never mutated.
 * @returns {THREE.Matrix4} A new Three.js matrix representing the same linear transform.
 * @throws {Error} If `m4f` is null/undefined or `m4f.element` is absent.
 *
 * @since    1.0.0
 * @access   public
 *
 * @memberof dsector
 *
 * @author   neoFuzz
 * @link     https://github.com/neoFuzz/dsec-web
 * @license  AGPLv3
 */
export function matrix4fToThree(m4f) {
    if (m4f == null) {
        throw new Error('matrix4fToThree: m4f must not be null or undefined');
    }
    if (m4f.element == null) {
        throw new Error('matrix4fToThree: m4f.element must not be null or undefined');
    }

    const e = m4f.element; // e[col][row]

    // THREE.Matrix4.set() takes arguments in row-major order:
    //   set(row0col0, row0col1, row0col2, row0col3,
    //       row1col0, row1col1, row1col2, row1col3,
    //       row2col0, row2col1, row2col2, row2col3,
    //       row3col0, row3col1, row3col2, row3col3)
    //
    // element[col][row] → row i, col j = e[j][i]
    return new THREE.Matrix4().set(
        e[0][0], e[1][0], e[2][0], e[3][0],   // row 0
        e[0][1], e[1][1], e[2][1], e[3][1],   // row 1
        e[0][2], e[1][2], e[2][2], e[3][2],   // row 2
        e[0][3], e[1][3], e[2][3], e[3][3]    // row 3
    );
}
