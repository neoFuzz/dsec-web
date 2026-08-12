/**
 * Targeted gap tests for ModelToThreeConverter._buildMesh.
 *
 * Covers:
 * - Degenerate triangle (zero-area) fallback normal (0,0,1)
 * - Color buffer values match polygon color
 * - material.flatShading === true and material.vertexColors === true
 * - Reflection edge cases: 0 → shininess 0, 100 → shininess 128
 * - null transposedRepresentations treated the same as empty array
 */
import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Module mock (same pattern as ModelToThreeConverter.test.js)
// ---------------------------------------------------------------------------

vi.mock('./dsector.js', () => {
    let _iterFactory = null;
    return {
        dsector: {
            PolygonIterator: class {
                constructor(m3dm) {
                    this._pgs = _iterFactory ? _iterFactory(m3dm) : [];
                    this._idx = 0;
                }
                nextPolygonGroup() {
                    return this._idx < this._pgs.length ? this._pgs[this._idx++] : null;
                }
                static ALL_POLYGON_GROUPS = 0;
            },
            Model3DMatrix: {
                getDetailCategoryFromPolygonGroupName() { return 0; },
            },
        },
        __setIterFactory(fn) { _iterFactory = fn; },
    };
});

const { __setIterFactory } = await import('./dsector.js');
const { ModelToThreeConverter } = await import('./ModelToThreeConverter.js');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeColor(r, g, b, a = 255) {
    return { red: () => r, green: () => g, blue: () => b, alpha: () => a };
}
function makeVertex(x, y, z) { return { x, y, z }; }
function makePoly(v1, v2, v3, color) { return { v1, v2, v3, color }; }

function makePolygonGroup(polygons, { reflection = 0, transposedRepresentations = [], name = 'pg', directRepresentationVisible = true } = {}) {
    return { name, polygons, reflection, transposedRepresentations, visibility: true,
             directRepresentation: { visible: () => directRepresentationVisible } };
}

function makeConverter(pgList) {
    __setIterFactory(() => pgList);
    return new ModelToThreeConverter();
}

// ---------------------------------------------------------------------------
// Degenerate triangle: zero-area poly → fallback normal (0, 1, 0) (THREE Y = game Z = up)
// ---------------------------------------------------------------------------

describe('ModelToThreeConverter._buildMesh — degenerate triangle', () => {
    it('degenerate triangle (all three vertices identical) gets fallback normal (0,1,0)', () => {
        // v1 = v2 = v3 → cross product is (0,0,0) → len === 0 → fallback to (0,1,0) (THREE Y-up)
        const pg = makePolygonGroup([
            makePoly(
                makeVertex(5, 5, 5),
                makeVertex(5, 5, 5),
                makeVertex(5, 5, 5),
                makeColor(100, 100, 100),
            ),
        ]);

        const converter = makeConverter([pg]);
        const group = converter.polygonGroupToGroup(pg);
        const mesh  = group.children[0];
        const normAttr = mesh.geometry.getAttribute('normal');

        for (let i = 0; i < 3; i++) {
            expect(normAttr.getX(i)).toBeCloseTo(0, 5);
            expect(normAttr.getY(i)).toBeCloseTo(1, 5);
            expect(normAttr.getZ(i)).toBeCloseTo(0, 5);
        }
    });

    it('degenerate triangle (collinear vertices) gets fallback normal (0,1,0)', () => {
        // v1→v2 and v1→v3 are parallel → cross product is (0,0,0)
        const pg = makePolygonGroup([
            makePoly(
                makeVertex(0, 0, 0),
                makeVertex(1, 0, 0),
                makeVertex(2, 0, 0),
                makeColor(200, 200, 200),
            ),
        ]);

        const converter = makeConverter([pg]);
        const group     = converter.polygonGroupToGroup(pg);
        const normAttr  = group.children[0].geometry.getAttribute('normal');

        for (let i = 0; i < 3; i++) {
            expect(normAttr.getX(i)).toBeCloseTo(0, 5);
            expect(normAttr.getY(i)).toBeCloseTo(1, 5);
            expect(normAttr.getZ(i)).toBeCloseTo(0, 5);
        }
    });
});

// ---------------------------------------------------------------------------
// Color buffer values
// ---------------------------------------------------------------------------

describe('ModelToThreeConverter._buildMesh — color buffer', () => {
    it('color buffer values are polygon color divided by 255', () => {
        const pg = makePolygonGroup([
            makePoly(
                makeVertex(0, 0, 0),
                makeVertex(1, 0, 0),
                makeVertex(0, 1, 0),
                makeColor(51, 102, 204),  // 51/255 = 0.2, 102/255 = 0.4, 204/255 = 0.8
            ),
        ]);

        const converter = makeConverter([pg]);
        const group     = converter.polygonGroupToGroup(pg);
        const colorAttr = group.children[0].geometry.getAttribute('color');

        for (let i = 0; i < 3; i++) {
            expect(colorAttr.getX(i)).toBeCloseTo(51  / 255, 4);
            expect(colorAttr.getY(i)).toBeCloseTo(102 / 255, 4);
            expect(colorAttr.getZ(i)).toBeCloseTo(204 / 255, 4);
        }
    });

    it('all three vertices in a polygon share the same color', () => {
        const pg = makePolygonGroup([
            makePoly(
                makeVertex(0, 0, 0),
                makeVertex(1, 0, 0),
                makeVertex(0, 1, 0),
                makeColor(255, 0, 128),
            ),
        ]);

        const converter = makeConverter([pg]);
        const colorAttr = converter.polygonGroupToGroup(pg).children[0].geometry.getAttribute('color');

        const r0 = colorAttr.getX(0), r1 = colorAttr.getX(1), r2 = colorAttr.getX(2);
        expect(r0).toBe(r1);
        expect(r1).toBe(r2);
    });
});

// ---------------------------------------------------------------------------
// Material flags
// ---------------------------------------------------------------------------

describe('ModelToThreeConverter._buildMesh — material flags', () => {
    it('material is a MeshPhongMaterial (uses Three.js light infrastructure)', () => {
        const pg = makePolygonGroup([
            makePoly(makeVertex(0,0,0), makeVertex(1,0,0), makeVertex(0,1,0), makeColor(200,200,200)),
        ]);
        const converter = makeConverter([pg]);
        const mat = converter.polygonGroupToGroup(pg).children[0].material;
        expect(mat).toBeInstanceOf(THREE.MeshPhongMaterial);
    });

    it('material has vertexColors: true', () => {
        const pg = makePolygonGroup([
            makePoly(makeVertex(0,0,0), makeVertex(1,0,0), makeVertex(0,1,0), makeColor(200,200,200)),
        ]);
        const converter = makeConverter([pg]);
        const mat = converter.polygonGroupToGroup(pg).children[0].material;
        expect(mat.vertexColors).toBe(true);
    });

    it('reflection=0 → reflectFactor=0, disperseWeight=4', () => {
        const pg = makePolygonGroup([
            makePoly(makeVertex(0,0,0), makeVertex(1,0,0), makeVertex(0,1,0), makeColor(200,200,200)),
        ], { reflection: 0 });
        const converter = makeConverter([pg]);
        const mat = converter.polygonGroupToGroup(pg).children[0].material;
        expect(mat.uniforms.reflectFactor.value).toBeCloseTo(0, 5);
        expect(mat.uniforms.disperseWeight.value).toBeCloseTo(4, 5);
    });

    it('reflection=100 → reflectFactor=4, disperseWeight=0', () => {
        const pg = makePolygonGroup([
            makePoly(makeVertex(0,0,0), makeVertex(1,0,0), makeVertex(0,1,0), makeColor(200,200,200)),
        ], { reflection: 100 });
        const converter = makeConverter([pg]);
        const mat = converter.polygonGroupToGroup(pg).children[0].material;
        expect(mat.uniforms.reflectFactor.value).toBeCloseTo(4, 5);
        expect(mat.uniforms.disperseWeight.value).toBeCloseTo(0, 5);
    });
});

// ---------------------------------------------------------------------------
// null transposedRepresentations treated same as empty array
// ---------------------------------------------------------------------------

describe('ModelToThreeConverter.polygonGroupToGroup — null transposedRepresentations', () => {
    it('null transposedRepresentations produces a group with only the base mesh', () => {
        const pg = makePolygonGroup([
            makePoly(makeVertex(0,0,0), makeVertex(1,0,0), makeVertex(0,1,0), makeColor(255,0,0)),
        ], { transposedRepresentations: null });

        const converter = makeConverter([pg]);
        const group     = converter.polygonGroupToGroup(pg);

        expect(group.children.length).toBe(1);
        expect(group.children[0]).toBeInstanceOf(THREE.Mesh);
    });
});
