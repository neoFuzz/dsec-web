/**
 * Unit tests for matrix4fToThree (task 2.2).
 *
 * Tests the conversion from game Matrix4f (column-major, element[col][row])
 * to THREE.Matrix4 (row-major .set() convention).
 *
 * Validates: Requirements 4.1, 4.3, 4.4
 */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { matrix4fToThree } from './matrix4fToThree.js';

// ---------------------------------------------------------------------------
// Minimal Matrix4f stub — mirrors the real class structure (element[col][row])
// without importing the full game engine.
// ---------------------------------------------------------------------------

/**
 * Build a plain object whose `element[col][row]` layout matches Matrix4f.
 * The 16 values are supplied in the same column-major order the real
 * Matrix4f constructor uses when given 16 args:
 *   index = col * 4 + row  →  element[col][row]
 */
function makeM4f(vals) {
    // vals supplied in column-major order: col0row0, col0row1, ..., col3row3
    const e = Array.from({ length: 4 }, () => Array(4).fill(0));
    let idx = 0;
    for (let col = 0; col < 4; col++) {
        for (let row = 0; row < 4; row++) {
            e[col][row] = vals[idx++];
        }
    }
    return { element: e };
}

/** Build an identity Matrix4f stub. */
function identity() {
    return makeM4f([
        1, 0, 0, 0,   // col 0
        0, 1, 0, 0,   // col 1
        0, 0, 1, 0,   // col 2
        0, 0, 0, 1,   // col 3
    ]);
}

/**
 * Build a Z-rotation Matrix4f stub for angle θ.
 *
 * The real Matrix4f.rotationZMatrix stores (using element[col][row]):
 *   element[0][0] = cos, element[1][0] = -sin   ← row 0
 *   element[0][1] = sin, element[1][1] =  cos   ← row 1
 *   element[2][2] = 1, element[3][3] = 1
 *
 * Reading the rotateZ$ff source: element[0][0]=end, element[1][1]=end,
 * element[1][0]=start (sin), element[0][1]=-start (-sin).
 * So the column-major layout (col0col1col2col3 each 4 rows):
 *   col0: [cos, sin, 0, 0]
 *   col1: [-sin, cos, 0, 0]
 *   col2: [0,    0,   1, 0]
 *   col3: [0,    0,   0, 1]
 */
function rotZMatrix(theta) {
    const s = Math.fround(Math.sin(theta));
    const c = Math.fround(Math.cos(theta));
    return makeM4f([
        c,  s,  0, 0,   // col 0: element[0][row]
        -s, c,  0, 0,   // col 1: element[1][row]
        0,  0,  1, 0,   // col 2
        0,  0,  0, 1,   // col 3
    ]);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('matrix4fToThree', () => {
    describe('input validation', () => {
        it('throws if m4f is null', () => {
            expect(() => matrix4fToThree(null)).toThrow(/null|undefined/i);
        });

        it('throws if m4f is undefined', () => {
            expect(() => matrix4fToThree(undefined)).toThrow(/null|undefined/i);
        });

        it('throws if m4f.element is null', () => {
            expect(() => matrix4fToThree({ element: null })).toThrow(/null|undefined/i);
        });
    });

    describe('identity matrix', () => {
        it('returns a THREE.Matrix4 with diagonal 1 and off-diagonal 0', () => {
            const result = matrix4fToThree(identity());
            expect(result).toBeInstanceOf(THREE.Matrix4);

            // elements is column-major Float32Array in Three.js:
            // index = col*4 + row, but THREE.Matrix4.set() is row-major.
            // Easier: decompose into a Euler to confirm it's identity, or check
            // known element positions directly.
            // THREE stores elements column-major: [m00,m10,m20,m30, m01,m11,...].
            const el = result.elements;
            // Diagonal: indices 0 (m00), 5 (m11), 10 (m22), 15 (m33)
            expect(el[0]).toBeCloseTo(1, 5);
            expect(el[5]).toBeCloseTo(1, 5);
            expect(el[10]).toBeCloseTo(1, 5);
            expect(el[15]).toBeCloseTo(1, 5);

            // All off-diagonal entries should be 0
            const diagIndices = new Set([0, 5, 10, 15]);
            el.forEach((v, i) => {
                if (!diagIndices.has(i)) {
                    expect(v).toBeCloseTo(0, 5);
                }
            });
        });

        it('determinant of identity is 1.0', () => {
            expect(matrix4fToThree(identity()).determinant()).toBeCloseTo(1.0, 5);
        });
    });

    describe('Z-rotation matrix (π/4)', () => {
        const theta = Math.PI / 4;
        const m4f = rotZMatrix(theta);

        it('does not mutate the input Matrix4f', () => {
            // Take a snapshot of element values before conversion
            const before = m4f.element.map(col => [...col]);
            matrix4fToThree(m4f);
            m4f.element.forEach((col, ci) => {
                col.forEach((v, ri) => {
                    expect(v).toBeCloseTo(before[ci][ri], 10);
                });
            });
        });

        it('transforms vertex (1, 0, 0) to (cos θ, sin θ, 0) within 1e-4', () => {
            // Applying a Z-rotation by θ to (1,0,0) should yield (cosθ, sinθ, 0).
            // We use THREE.Vector3.applyMatrix4 to apply the result of matrix4fToThree.
            const threeMatrix = matrix4fToThree(m4f);
            const v = new THREE.Vector3(1, 0, 0);
            v.applyMatrix4(threeMatrix);

            // Float32 trig precision is ≈ 1e-7, so 1e-4 is very generous
            expect(v.x).toBeCloseTo(Math.cos(theta), 4);
            expect(v.y).toBeCloseTo(Math.sin(theta), 4);
            expect(v.z).toBeCloseTo(0, 4);
        });

        it('determinant is 1.0 (pure rotation, no scaling)', () => {
            expect(matrix4fToThree(m4f).determinant()).toBeCloseTo(1.0, 5);
        });
    });

    describe('X-rotation matrix (π)', () => {
        /**
         * rotationXMatrix(π): element layout (col-major):
         *   col0: [1, 0,  0, 0]
         *   col1: [0, -1, 0, 0]   (cos π = -1)
         *   col2: [0, 0, -1, 0]   (but sign depends on rotateX$ff convention)
         *   col3: [0, 0,  0, 1]
         *
         * From rotateX$ff: element[1][1]=cos, element[2][2]=cos,
         *                  element[2][1]=sin, element[1][2]=-sin
         * For θ=π: sin=0, cos=-1
         *   col0: [1, 0,  0, 0]
         *   col1: [0, -1, 0, 0]
         *   col2: [0, 0, -1, 0]
         *   col3: [0, 0,  0, 1]
         */
        const s = Math.fround(Math.sin(Math.PI));  // ≈ 0
        const c = Math.fround(Math.cos(Math.PI));  // -1
        const m4f = makeM4f([
            1, 0, 0, 0,
            0, c, s, 0,
            0, -s, c, 0,
            0, 0, 0, 1,
        ]);

        it('transforms (0, 1, 0) to (0, -1, 0) within 1e-4', () => {
            const result = matrix4fToThree(m4f);
            const v = new THREE.Vector3(0, 1, 0);
            v.applyMatrix4(result);
            expect(v.x).toBeCloseTo(0, 4);
            expect(v.y).toBeCloseTo(-1, 4);
            expect(v.z).toBeCloseTo(0, 4);
        });

        it('determinant is 1.0', () => {
            expect(matrix4fToThree(m4f).determinant()).toBeCloseTo(1.0, 5);
        });
    });

    describe('return type', () => {
        it('returns a THREE.Matrix4 instance', () => {
            expect(matrix4fToThree(identity())).toBeInstanceOf(THREE.Matrix4);
        });
    });
});
