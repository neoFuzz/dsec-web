/**
 * Property-based tests for matrix4fToThree (task 2.3).
 *
 * **Property 3: Matrix Round-Trip Accuracy**
 *   For any pure rotation Matrix4f, matrix4fToThree(R).determinant() is within
 *   1e-5 of 1.0 — confirming no scaling or shearing is introduced.
 *   The input Matrix4f is never mutated.
 *
 * Validates: Requirements 4.2, 4.4
 */
import { describe, it } from 'vitest';
import * as fc from 'fast-check';
import * as THREE from 'three';
import { matrix4fToThree } from './matrix4fToThree.js';

// ---------------------------------------------------------------------------
// Helpers — pure JS stubs, no game engine dependency
// ---------------------------------------------------------------------------

/**
 * Build a Matrix4f stub from 16 values in column-major order
 * (matches element[col][row] layout used by the real Matrix4f).
 */
function makeM4fRaw(vals) {
    const e = Array.from({ length: 4 }, () => Array(4).fill(0));
    let idx = 0;
    for (let col = 0; col < 4; col++) {
        for (let row = 0; row < 4; row++) {
            e[col][row] = vals[idx++];
        }
    }
    return { element: e };
}

/**
 * Build a Z-rotation Matrix4f for angle θ (float32 precision, matching Matrix4f.rotateZ$ff).
 *   col0: [cosθ, sinθ, 0, 0]
 *   col1: [-sinθ, cosθ, 0, 0]
 *   col2: [0, 0, 1, 0]
 *   col3: [0, 0, 0, 1]
 */
function rotZStub(theta) {
    const s = Math.fround(Math.sin(theta));
    const c = Math.fround(Math.cos(theta));
    return makeM4fRaw([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}

/**
 * Build an X-rotation Matrix4f for angle θ.
 *   col0: [1, 0, 0, 0]
 *   col1: [0, cosθ, sinθ, 0]
 *   col2: [0, -sinθ, cosθ, 0]
 *   col3: [0, 0, 0, 1]
 */
function rotXStub(theta) {
    const s = Math.fround(Math.sin(theta));
    const c = Math.fround(Math.cos(theta));
    return makeM4fRaw([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]);
}

/**
 * Build a Y-rotation Matrix4f for angle θ.
 *   col0: [cosθ, 0, -sinθ, 0]
 *   col1: [0, 1, 0, 0]
 *   col2: [sinθ, 0, cosθ, 0]
 *   col3: [0, 0, 0, 1]
 */
function rotYStub(theta) {
    const s = Math.fround(Math.sin(theta));
    const c = Math.fround(Math.cos(theta));
    return makeM4fRaw([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]);
}

/** Deep-clone a Matrix4f stub's element array for mutation checking. */
function cloneElements(m4f) {
    return m4f.element.map(col => [...col]);
}

// ---------------------------------------------------------------------------
// Arbitrary generators
// ---------------------------------------------------------------------------

/** Arbitrary rotation angle in [-2π, 2π] (double range, no NaN/Infinity) */
const arbAngle = fc.double({ min: -2 * Math.PI, max: 2 * Math.PI, noNaN: true });

// ---------------------------------------------------------------------------
// Property 3: determinant of any pure rotation is ≈ 1.0
// ---------------------------------------------------------------------------

describe('Property 3: Matrix Round-Trip Accuracy', () => {

    it('rotZ: determinant ≈ 1.0 for any rotation angle', () => {
        fc.assert(
            fc.property(arbAngle, (theta) => {
                const m4f = rotZStub(theta);
                const det = matrix4fToThree(m4f).determinant();
                return Math.abs(det - 1.0) < 1e-5;
            }),
            { numRuns: 500 },
        );
    });

    it('rotX: determinant ≈ 1.0 for any rotation angle', () => {
        fc.assert(
            fc.property(arbAngle, (theta) => {
                const m4f = rotXStub(theta);
                const det = matrix4fToThree(m4f).determinant();
                return Math.abs(det - 1.0) < 1e-5;
            }),
            { numRuns: 500 },
        );
    });

    it('rotY: determinant ≈ 1.0 for any rotation angle', () => {
        fc.assert(
            fc.property(arbAngle, (theta) => {
                const m4f = rotYStub(theta);
                const det = matrix4fToThree(m4f).determinant();
                return Math.abs(det - 1.0) < 1e-5;
            }),
            { numRuns: 500 },
        );
    });

    it('composed rotX ∘ rotZ: determinant ≈ 1.0 for any pair of angles', () => {
        fc.assert(
            fc.property(arbAngle, arbAngle, (alpha, beta) => {
                // Compose by multiplying the element arrays directly (simple row×col)
                const rz = rotZStub(alpha);
                const rx = rotXStub(beta);

                // Multiply rz * rx (result[col][row] = Σ_k rz.e[k][row] * rx.e[col][k])
                const e = Array.from({ length: 4 }, () => Array(4).fill(0));
                for (let col = 0; col < 4; col++) {
                    for (let row = 0; row < 4; row++) {
                        let sum = 0;
                        for (let k = 0; k < 4; k++) {
                            sum += rz.element[k][row] * rx.element[col][k];
                        }
                        e[col][row] = sum;
                    }
                }
                const composed = { element: e };
                const det = matrix4fToThree(composed).determinant();
                return Math.abs(det - 1.0) < 1e-4;  // slightly relaxed for float32 compose
            }),
            { numRuns: 300 },
        );
    });

    // -----------------------------------------------------------------------
    // Non-mutation check (Requirement 4.4)
    // -----------------------------------------------------------------------

    it('rotZ: input Matrix4f is never mutated', () => {
        fc.assert(
            fc.property(arbAngle, (theta) => {
                const m4f = rotZStub(theta);
                const before = cloneElements(m4f);
                matrix4fToThree(m4f);
                // Every element must be bit-identical to what it was before
                return m4f.element.every((col, ci) =>
                    col.every((v, ri) => v === before[ci][ri])
                );
            }),
            { numRuns: 300 },
        );
    });

    it('rotX: input Matrix4f is never mutated', () => {
        fc.assert(
            fc.property(arbAngle, (theta) => {
                const m4f = rotXStub(theta);
                const before = cloneElements(m4f);
                matrix4fToThree(m4f);
                return m4f.element.every((col, ci) =>
                    col.every((v, ri) => v === before[ci][ri])
                );
            }),
            { numRuns: 300 },
        );
    });

    it('rotY: input Matrix4f is never mutated', () => {
        fc.assert(
            fc.property(arbAngle, (theta) => {
                const m4f = rotYStub(theta);
                const before = cloneElements(m4f);
                matrix4fToThree(m4f);
                return m4f.element.every((col, ci) =>
                    col.every((v, ri) => v === before[ci][ri])
                );
            }),
            { numRuns: 300 },
        );
    });

    // -----------------------------------------------------------------------
    // Sanity: identity matrix has determinant exactly 1 and is not mutated
    // -----------------------------------------------------------------------

    it('identity matrix: determinant === 1.0 and input not mutated', () => {
        const identity = makeM4fRaw([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
        const before = cloneElements(identity);
        const det = matrix4fToThree(identity).determinant();
        const notMutated = identity.element.every((col, ci) =>
            col.every((v, ri) => v === before[ci][ri])
        );
        // Both must hold
        if (Math.abs(det - 1.0) >= 1e-5) return false;
        if (!notMutated) return false;
    });
});
