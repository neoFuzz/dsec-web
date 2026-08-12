/**
 * Property-based tests for ModelToThreeConverter.
 *
 * **Property 2: Model Conversion Idempotency**
 *   Calling `convert()` twice with the same model returns the exact same
 *   THREE.Group reference (=== equality). No duplicate geometry is created.
 *   Validates: Requirements 5.2
 *
 * **Property 7: Level-0 geometry coverage**
 *   convert() includes all level-0 polygon groups in the returned Group.
 *   Non-zero levels are excluded (only highest detail is rendered for now).
 *   Validates: Requirements 5.1, 5.8
 */
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import * as THREE from 'three';
import { vi } from 'vitest';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeColor(r, g, b, a = 255) {
    return { red: () => r, green: () => g, blue: () => b, alpha: () => a };
}
function makeVertex(x, y, z) { return { x, y, z }; }
function makePoly(v1, v2, v3) {
    return { v1, v2, v3, color: makeColor(200, 200, 200) };
}

function makePolygonGroup(name = 'pg', visible = true) {
    return {
        name,
        polygons: [
            makePoly(makeVertex(0, 0, 0), makeVertex(1, 0, 0), makeVertex(0, 1, 0)),
        ],
        reflection: 10,
        transposedRepresentations: [],
        visibility: visible,
        directRepresentation: { visible: () => true },
    };
}

function makeModel3DMatrix(filepath, pgList) {
    return { absoluteFilepath: filepath, _pgs: pgList };
}

// ---------------------------------------------------------------------------
// Module mock
// ---------------------------------------------------------------------------

vi.mock('./dsector.js', () => {
    return {
        dsector: {
            PolygonIterator: class {
                constructor(m3dm, criteria) {
                    const all = (m3dm && m3dm._pgs) ? m3dm._pgs : [];
                    // VISIBLE_POLYGON_GROUPS = 2: filter out groups with visibility=false
                    this._pgs = criteria === 2
                        ? all.filter(pg => pg.visibility !== false)
                        : all;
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
                    const m = /detail=(\d+)/.exec(name);
                    return m ? parseInt(m[1], 10) : 0;
                },
            },
        },
    };
});

const { ModelToThreeConverter } = await import('./ModelToThreeConverter.js');

// ---------------------------------------------------------------------------
// Property 2: Model Conversion Idempotency
// Validates: Requirements 5.2
// ---------------------------------------------------------------------------

describe('Property 2: Model Conversion Idempotency', () => {
    it('convert() twice with the same model returns the identical THREE.Group reference', () => {
        const arbModel = fc.record({
            filepath: fc.string({ minLength: 1, maxLength: 40 })
                .map(s => `models/${s}.xml`),
            pgCount: fc.integer({ min: 1, max: 4 }),
        }).map(({ filepath, pgCount }) => {
            const pgs = Array.from({ length: pgCount }, (_, i) =>
                makePolygonGroup(`detail=${i % 3}`)
            );
            return makeModel3DMatrix(filepath, pgs);
        });

        fc.assert(
            fc.property(arbModel, (model) => {
                const converter = new ModelToThreeConverter();
                const g1 = converter.convert(model);
                const g2 = converter.convert(model);
                return g1 === g2;
            }),
            { numRuns: 200 },
        );
    });

    it('different models produce different THREE.Group instances', () => {
        const arbPair = fc.tuple(
            fc.string({ minLength: 1, maxLength: 20 }),
            fc.string({ minLength: 1, maxLength: 20 }),
        ).filter(([a, b]) => a !== b).map(([a, b]) => [
            makeModel3DMatrix(`models/${a}.xml`, [makePolygonGroup('pg1')]),
            makeModel3DMatrix(`models/${b}.xml`, [makePolygonGroup('pg2')]),
        ]);

        fc.assert(
            fc.property(arbPair, ([modelA, modelB]) => {
                const converter = new ModelToThreeConverter();
                return converter.convert(modelA) !== converter.convert(modelB);
            }),
            { numRuns: 100 },
        );
    });
});

// ---------------------------------------------------------------------------
// Property 7: Level-0 coverage
// Validates: Requirements 5.1, 5.8
// ---------------------------------------------------------------------------

describe('Property 7: Min-level polygon group coverage', () => {
    it('convert() includes all groups at the minimum visible detail level', () => {
        const arbModel = fc.integer({ min: 1, max: 5 }).map(count => {
            const pgs = Array.from({ length: count }, () =>
                makePolygonGroup('detail=0')
            );
            return makeModel3DMatrix(`models/level0_${count}.xml`, pgs);
        });

        fc.assert(
            fc.property(arbModel, (model) => {
                const converter = new ModelToThreeConverter();
                const group = converter.convert(model);
                return group.children.length === model._pgs.length;
            }),
            { numRuns: 100 },
        );
    });

    it('excludes ghost-named groups even when visibility=true', () => {
        const arbModel = fc.tuple(
            fc.integer({ min: 1, max: 3 }),
            fc.integer({ min: 1, max: 3 }),
        ).map(([vis, ghost]) => {
            const pgs = [
                ...Array.from({ length: vis }, () => makePolygonGroup('detail=0', true)),
                ...Array.from({ length: ghost }, () => makePolygonGroup('ghost, detail=0', true)), // visible=true but named ghost
            ];
            return { model: makeModel3DMatrix(`models/ghost_${vis}_${ghost}.xml`, pgs), vis };
        });

        fc.assert(
            fc.property(arbModel, ({ model, vis }) => {
                const converter = new ModelToThreeConverter();
                const group = converter.convert(model);
                return group.children.length === vis;
            }),
            { numRuns: 100 },
        );
    });

    it('when multiple levels present, only min NON-GHOST level is included', () => {
        const arbModel = fc.tuple(
            fc.integer({ min: 1, max: 3 }),
            fc.integer({ min: 1, max: 3 }),
        ).map(([l0count, l1count]) => {
            const pgs = [
                ...Array.from({ length: l0count }, () => makePolygonGroup('detail=0')),
                ...Array.from({ length: l1count }, () => makePolygonGroup('detail=1')),
            ];
            return { model: makeModel3DMatrix(`models/mixed_${l0count}_${l1count}.xml`, pgs), l0count };
        });

        fc.assert(
            fc.property(arbModel, ({ model, l0count }) => {
                const converter = new ModelToThreeConverter();
                const group = converter.convert(model);
                return group.children.length === l0count;
            }),
            { numRuns: 100 },
        );
    });

    it('squareLoop pattern: ghost at level=0, visual at level=1 → shows level 1 groups', () => {
        // Matches real squareLoop1.xml: "ghost, detail=0" (collision) + "detail=1", "detail=2", ...
        const pgs = [
            makePolygonGroup('ghost, detail=0', true),  // collision — must be excluded
            makePolygonGroup('detail=1', true),          // visual min level
            makePolygonGroup('detail=2', true),          // coarser visual
        ];
        const model = makeModel3DMatrix('models/squareLoop1.xml', pgs);
        const converter = new ModelToThreeConverter();
        const group = converter.convert(model);
        // Only the detail=1 group at min non-ghost level should be included
        expect(group.children.length).toBe(1);
    });

    it('returns a THREE.Group instance', () => {
        fc.assert(
            fc.property(fc.constant(null), () => {
                const model = makeModel3DMatrix('models/test.xml', [makePolygonGroup('detail=0')]);
                const converter = new ModelToThreeConverter();
                return converter.convert(model) instanceof THREE.Group;
            }),
            { numRuns: 1 },
        );
    });
});
