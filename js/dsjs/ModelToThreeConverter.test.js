/**
 * Unit tests for ModelToThreeConverter.
 *
 * These tests use lightweight stubs for PolygonGroup and Model3DMatrix so that
 * no game-engine initialisation is required.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Minimal stubs — no dsector namespace dependency in tests
// ---------------------------------------------------------------------------

/**
 * Build a minimal stub CWColor.
 * @param {number} r @param {number} g @param {number} b @param {number} a
 */
function makeColor(r, g, b, a = 255) {
    return { red: () => r, green: () => g, blue: () => b, alpha: () => a };
}

/**
 * Build a stub Vertex.
 */
function makeVertex(x, y, z) {
    return { x, y, z };
}

/**
 * Build a stub Polygon.
 */
function makePoly(v1, v2, v3, color) {
    return { v1, v2, v3, color };
}

/**
 * Build a stub PolygonGroup with the provided polygons.
 * @param {object[]} polygons
 * @param {object} [opts]
 * @param {number} [opts.reflection=0]
 * @param {object[]} [opts.transposedRepresentations=[]]
 * @param {string} [opts.name='pg1']
 */
function makePolygonGroup(polygons, {
    reflection = 0,
    transposedRepresentations = [],
    name = 'pg1',
    visibility = true,
    directRepresentationVisible = true,
} = {}) {
    return {
        name, polygons, reflection, transposedRepresentations, visibility,
        directRepresentation: { visible: () => directRepresentationVisible },
    };
}

// ---------------------------------------------------------------------------
// Isolated implementation — extracted from ModelToThreeConverter so tests
// don't need the game namespace. We import the real class by pulling it out
// of a partial mock of its dependencies.
// ---------------------------------------------------------------------------

// We need to test the real implementation but ModelToThreeConverter imports
// `dsector` which imports the whole game engine. We therefore mock that import.

vi.mock('./dsector.js', () => {
    // We'll inject a PolygonIterator stub per test via the __setIter helper
    let _iterFactory = null;
    return {
        dsector: {
            PolygonIterator: class {
                constructor(m3dm, sel) {
                    const all = _iterFactory ? _iterFactory(m3dm) : [];
                    // VISIBLE_POLYGON_GROUPS = 2: filter out groups with visibility=false
                    this._pgs = sel === 2 ? all.filter(pg => pg.visibility !== false) : all;
                    this._idx = 0;
                }
                nextPolygonGroup() {
                    return this._idx < this._pgs.length ? this._pgs[this._idx++] : null;
                }
                static ALL_POLYGON_GROUPS = 0;
                static VISIBLE_POLYGON_GROUPS = 2;
            },
            Model3DMatrix: {
                getDetailCategoryFromPolygonGroupName(name) {
                    // Parse `detail=N` from name, return 0 if absent
                    const m = /detail=(\d+)/.exec(name);
                    return m ? parseInt(m[1], 10) : 0;
                },
            },
        },
        __setIterFactory(fn) { _iterFactory = fn; },
    };
});

// Import after mocking
const { __setIterFactory } = await import('./dsector.js');
const { ModelToThreeConverter } = await import('./ModelToThreeConverter.js');

// ---------------------------------------------------------------------------
// Helper: build a converter and wire a PolygonGroup list into the iterator
// ---------------------------------------------------------------------------
function makeConverter(pgList) {
    __setIterFactory(() => pgList);
    return new ModelToThreeConverter();
}

function makeModel(filepath, pgList) {
    __setIterFactory(() => pgList);
    return { absoluteFilepath: filepath };
}

// ---------------------------------------------------------------------------
// 6.3 Unit tests
// ---------------------------------------------------------------------------

describe('ModelToThreeConverter — unit tests', () => {
    describe('polygonGroupToGroup: geometry construction', () => {
        it('produces positions.count === 3 and normals.count === 3 for a single polygon', () => {
            const pg = makePolygonGroup([
                makePoly(
                    makeVertex(0, 0, 0),
                    makeVertex(1, 0, 0),
                    makeVertex(0, 1, 0),
                    makeColor(255, 0, 0),
                ),
            ]);

            const converter = makeConverter([pg]);
            const group = converter.polygonGroupToGroup(pg);

            // The first child of the group is the base mesh
            const mesh = group.children[0];
            expect(mesh).toBeInstanceOf(THREE.Mesh);

            const posAttr = mesh.geometry.getAttribute('position');
            const normAttr = mesh.geometry.getAttribute('normal');

            expect(posAttr.count).toBe(3);  // 1 polygon × 3 vertices
            expect(normAttr.count).toBe(3);
        });

        it('normal vector has unit length (± 1e-5)', () => {
            const pg = makePolygonGroup([
                makePoly(
                    makeVertex(0, 0, 0),
                    makeVertex(1, 0, 0),
                    makeVertex(0, 1, 0),
                    makeColor(128, 128, 128),
                ),
            ]);

            const converter = makeConverter([pg]);
            const group = converter.polygonGroupToGroup(pg);
            const mesh = group.children[0];
            const normAttr = mesh.geometry.getAttribute('normal');

            // All 3 normals should be identical and unit-length
            for (let i = 0; i < 3; i++) {
                const nx = normAttr.getX(i);
                const ny = normAttr.getY(i);
                const nz = normAttr.getZ(i);
                const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
                expect(len).toBeCloseTo(1.0, 5);
            }
        });
    });

    describe('polygonGroupToGroup: material', () => {
        it('material uses dLDS/rLDS/reflection from polygon group', () => {
            const pg = makePolygonGroup(
                [makePoly(
                    makeVertex(0, 0, 0),
                    makeVertex(1, 0, 0),
                    makeVertex(0, 1, 0),
                    makeColor(200, 200, 200),
                )],
                { reflection: 50 },
            );

            const converter = makeConverter([pg]);
            const group = converter.polygonGroupToGroup(pg);
            const mesh = group.children[0];
            // Custom shader material — check uniforms
            expect(mesh.material.uniforms.reflectFactor.value).toBeCloseTo(2.0, 5); // 50*4/100=2
            expect(mesh.material.uniforms.disperseWeight.value).toBeCloseTo(2.0, 5); // 4-2=2
        });

        it('material.transparent === true when any polygon has alpha < 255', () => {
            const pg = makePolygonGroup([
                makePoly(
                    makeVertex(0, 0, 0),
                    makeVertex(1, 0, 0),
                    makeVertex(0, 1, 0),
                    makeColor(255, 0, 0, 128), // alpha 128
                ),
            ]);

            const converter = makeConverter([pg]);
            const group = converter.polygonGroupToGroup(pg);
            const mesh = group.children[0];
            expect(mesh.material.transparent).toBe(true);
        });

        it('material.transparent === false when all polygons have alpha === 255', () => {
            const pg = makePolygonGroup([
                makePoly(
                    makeVertex(0, 0, 0),
                    makeVertex(1, 0, 0),
                    makeVertex(0, 1, 0),
                    makeColor(255, 0, 0, 255),
                ),
            ]);

            const converter = makeConverter([pg]);
            const group = converter.polygonGroupToGroup(pg);
            const mesh = group.children[0];
            expect(mesh.material.transparent).toBe(false);
        });
    });

    describe('polygonGroupToGroup: transposed representations', () => {
        it('adds one child mesh per transposed representation plus the base mesh', () => {
            // A representation with an identity matrix4f
            const identityMatrix4f = {
                element: [
                    [1, 0, 0, 0],
                    [0, 1, 0, 0],
                    [0, 0, 1, 0],
                    [0, 0, 0, 1],
                ],
            };
            const rep1 = { transformationMatrix: identityMatrix4f, visible: () => true };
            const rep2 = { transformationMatrix: identityMatrix4f, visible: () => true };

            const pg = makePolygonGroup(
                [makePoly(
                    makeVertex(0, 0, 0),
                    makeVertex(1, 0, 0),
                    makeVertex(0, 1, 0),
                    makeColor(100, 100, 100),
                )],
                { transposedRepresentations: [rep1, rep2] },
            );

            const converter = makeConverter([pg]);
            const group = converter.polygonGroupToGroup(pg);

            // 1 base + 2 transposed
            expect(group.children.length).toBe(3);
            group.children.forEach(child => expect(child).toBeInstanceOf(THREE.Mesh));
        });
    });

    describe('convert: geometry counts for multiple polygons', () => {
        it('positions.count === k*3 for k polygons', () => {
            const k = 4;
            const polygons = Array.from({ length: k }, (_, idx) =>
                makePoly(
                    makeVertex(idx,     0, 0),
                    makeVertex(idx + 1, 0, 0),
                    makeVertex(idx,     1, 0),
                    makeColor(100, 100, 100),
                )
            );
            const pg = makePolygonGroup(polygons, { name: 'pg' });
            const converter = makeConverter([pg]);
            const group = converter.polygonGroupToGroup(pg);
            const mesh = group.children[0];
            const posAttr = mesh.geometry.getAttribute('position');
            expect(posAttr.count).toBe(k * 3);
        });
    });
});
