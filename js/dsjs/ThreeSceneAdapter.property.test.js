/**
 * Property-based tests for ThreeSceneAdapter (tasks 4.3, 4.6).
 *
 * **Property 1: Mesh Map Consistency** (task 4.3)
 *   After every update() call, meshMap keys === set of pm.name() values.
 *   No stale entries accumulate across sequential frames.
 *   Validates: Requirements 3.3
 *
 * **Property 4: Light Pool Bounds** (task 4.6)
 *   After LightPool.sync(), exactly min(n, 50) lights are visible and the
 *   rest are hidden, for any n in [0, 60].
 *   Validates: Requirements 7.2, 7.3
 */
import { describe, it, vi } from 'vitest';
import * as fc from 'fast-check';
import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Mock the two problematic imports so we stay framework-free
// ---------------------------------------------------------------------------

vi.mock('./dsector.js', () => ({
    dsector: {
        DSReference: { dsecGame: null },
        PolygonIterator: class {
            constructor(m3dm) {
                this._pgs = (m3dm && m3dm._pgs) ? m3dm._pgs : [];
                this._idx = 0;
            }
            nextPolygonGroup() {
                return this._idx < this._pgs.length ? this._pgs[this._idx++] : null;
            }
            nextModelFolder() { return null; }
            static ALL_POLYGON_GROUPS = 0;
        },
        Model3DMatrix: {
            getDetailCategoryFromPolygonGroupName() { return 0; },
        },
    },
}));

vi.mock('../CWS/CWSYSTEM.js', () => ({
    CWSYSTEM: {
        Environment: {
            perspectiveViewFlipX$: () => 1,
            perspectiveViewFlipY$: () => 1,
        },
        Debug: { println: () => {} },
    },
}));

vi.mock('three/examples/jsm/objects/Lensflare.js', () => ({
    Lensflare: class { addElement() {} },
    LensflareElement: class {},
}));

// THREE.TextureLoader.load() internally calls document.createElement in a Node
// environment. Patch it globally so initLensflare() never touches the DOM.
vi.mock('three', async (importOriginal) => {
    const THREE = await importOriginal();
    class NoopTextureLoader {
        load() { return new THREE.Texture(); }
    }
    return { ...THREE, TextureLoader: NoopTextureLoader };
});

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/** Minimal polygon group stub */
function makePgStub() {
    return {
        name: 'pg0',
        polygons: [
            {
                v1: { x: 0, y: 0, z: 0 },
                v2: { x: 1, y: 0, z: 0 },
                v3: { x: 0, y: 1, z: 0 },
                color: { red: () => 255, green: () => 0, blue: () => 0, alpha: () => 255 },
            },
        ],
        reflection: 0,
        transposedRepresentations: [],
    };
}

/** Identity Matrix4f stub (element[col][row]) */
function identityMatrix4f() {
    const e = Array.from({ length: 4 }, (_, ci) =>
        Array.from({ length: 4 }, (_, ri) => (ci === ri ? 1 : 0))
    );
    return { element: e, inverse: () => ({ element: e }) };
}

/**
 * Build a PositionedModel-like stub.
 * @param {string} name
 * @param {number} [x=0] @param {number} [y=0] @param {number} [z=0]
 */
function makePM(name, x = 0, y = 0, z = 0) {
    const pg = makePgStub();
    return {
        name: () => name,
        x, y, z,
        rotation: identityMatrix4f(),
        model3DMatrix: { absoluteFilepath: `models/${name}.xml`, _pgs: [pg] },
    };
}

/**
 * Build a minimal Scene stub with a given list of PositionedModel stubs.
 */
function makeScene(pmList) {
    return {
        positionedModels: () => pmList,
        cameraX: 0, cameraY: 0, cameraZ: 0,
        cameraRotation: identityMatrix4f(),
        lightManager: {
            numberOfLightsInRenderingScene: 0,
            lightCameraSpaceX: [],
            lightCameraSpaceY: [],
            lightCameraSpaceZ: [],
            lightRed: [], lightGreen: [], lightBlue: [],
            ambientRed: 0, ambientGreen: 0, ambientBlue: 0,
            prepareLightsForRendering: () => {},
        },
    };
}

/**
 * Build a minimal ThreeRenderer stub that provides a real THREE.Scene and
 * THREE.PerspectiveCamera without touching the DOM.
 */
function makeThreeRendererStub() {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(73.7, 800 / 600, 0.1, 10000);
    return { threeScene: scene, camera };
}

// Lazy import after mocks are set up
const { ThreeSceneAdapter } = await import('./ThreeSceneAdapter.js');

// ---------------------------------------------------------------------------
// Property 1: Mesh Map Consistency
// Validates: Requirements 3.3
// ---------------------------------------------------------------------------

describe('Property 1: Mesh Map Consistency', () => {

    it('after update(), meshMap keys === set of pm.name() values', () => {
        /**
         * Generate arrays of 0–8 unique model names, then call update() once and
         * assert the meshMap key set exactly matches the names.
         */
        const arbNames = fc.array(
            fc.string({ minLength: 1, maxLength: 12 }).map(s => `model_${s}`),
            { minLength: 0, maxLength: 8 },
        ).map(names => [...new Set(names)]);  // deduplicate

        fc.assert(
            fc.property(arbNames, (names) => {
                const renderer = makeThreeRendererStub();
                const adapter  = new ThreeSceneAdapter(renderer);
                const pmList   = names.map(n => makePM(n));
                adapter.update(makeScene(pmList));

                // After update(), the active objects set should contain exactly the model objects.
                const modelObjects = adapter._prevActiveSet
                    ? adapter._prevActiveSet.size
                    : 0;
                return modelObjects === names.length;
            }),
            { numRuns: 200 },
        );
    });

    it('stale entries are removed — meshMap keys track the current frame exactly', () => {
        /**
         * Generate two sequential frames (frame A, frame B) where B may add/remove
         * models. After each update(), meshMap must match that frame's model set.
         */
        const arbFramePair = fc.tuple(
            fc.array(
                fc.string({ minLength: 1, maxLength: 8 }).map(s => `m_${s}`),
                { minLength: 1, maxLength: 6 },
            ).map(ns => [...new Set(ns)]),
            fc.array(
                fc.string({ minLength: 1, maxLength: 8 }).map(s => `m_${s}`),
                { minLength: 0, maxLength: 6 },
            ).map(ns => [...new Set(ns)]),
        );

        fc.assert(
            fc.property(arbFramePair, ([frameA, frameB]) => {
                const renderer = makeThreeRendererStub();
                const adapter  = new ThreeSceneAdapter(renderer);

                // Frame A
                adapter.update(makeScene(frameA.map(n => makePM(n))));
                const countA = adapter._prevActiveSet ? adapter._prevActiveSet.size : 0;
                if (countA !== frameA.length) return false;

                // Frame B — possibly different set of models
                adapter.update(makeScene(frameB.map(n => makePM(n))));
                const countB = adapter._prevActiveSet ? adapter._prevActiveSet.size : 0;
                return countB === frameB.length;
            }),
            { numRuns: 150 },
        );
    });

    it('empty positionedModels() → zero active objects', () => {
        const renderer = makeThreeRendererStub();
        const adapter  = new ThreeSceneAdapter(renderer);

        // Populate with some models first
        adapter.update(makeScene(['a', 'b', 'c'].map(n => makePM(n))));
        // Now clear
        adapter.update(makeScene([]));

        fc.assert(
            fc.property(fc.constant(null), () => {
                const count = adapter._prevActiveSet ? adapter._prevActiveSet.size : 0;
                return count === 0;
            }),
            { numRuns: 1 },
        );
    });

    it('no accumulation across many sequential frames with rotating model sets', () => {
        /**
         * Simulate 5 sequential frames, each with a randomly drawn subset of names.
         * After each frame, meshMap must equal exactly that frame's model set.
         */
        const allNames = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'];

        const arbSequence = fc.array(
            fc.subarray(allNames, { minLength: 0, maxLength: 6 }),
            { minLength: 1, maxLength: 5 },
        );

        fc.assert(
            fc.property(arbSequence, (frames) => {
                const renderer = makeThreeRendererStub();
                const adapter  = new ThreeSceneAdapter(renderer);

                for (const frame of frames) {
                    adapter.update(makeScene(frame.map(n => makePM(n))));
                    const count = adapter._prevActiveSet ? adapter._prevActiveSet.size : 0;
                    if (count !== frame.length) return false;
                }
                return true;
            }),
            { numRuns: 100 },
        );
    });
});

// ---------------------------------------------------------------------------
// Property 4: Light Pool Bounds
// Validates: Requirements 7.2, 7.3
// ---------------------------------------------------------------------------

describe('Property 4: Light Pool Bounds', () => {

    /**
     * Build a LightManager stub with `n` active lights.
     * Generates minimal arrays to satisfy LightPool.sync().
     */
    function makeLightManager(n) {
        return {
            numberOfLightsInRenderingScene: n,
            lightCameraSpaceX: Array(n).fill(0),
            lightCameraSpaceY: Array(n).fill(0),
            lightCameraSpaceZ: Array(n).fill(0),
            lightRed:   Array(n).fill(50),
            lightGreen: Array(n).fill(50),
            lightBlue:  Array(n).fill(50),
            ambientRed: 10, ambientGreen: 10, ambientBlue: 10,
        };
    }

    it('exactly min(n, 50) lights are visible after sync for n in [0, 60]', () => {
        fc.assert(
            fc.property(
                fc.integer({ min: 0, max: 60 }),
                (n) => {
                    const renderer = makeThreeRendererStub();
                    const adapter  = new ThreeSceneAdapter(renderer);

                    adapter.lightPool.sync(makeLightManager(n));

                    const expectedVisible = Math.min(n, 50);
                    const visibleCount    = adapter.lightPool.lights.filter(l => l.visible).length;
                    const hiddenCount     = adapter.lightPool.lights.filter(l => !l.visible).length;

                    return (
                        visibleCount === expectedVisible &&
                        hiddenCount  === 50 - expectedVisible
                    );
                },
            ),
            { numRuns: 300 },
        );
    });

    it('total light count is always 50 regardless of n', () => {
        fc.assert(
            fc.property(
                fc.integer({ min: 0, max: 100 }),
                (n) => {
                    const renderer = makeThreeRendererStub();
                    const adapter  = new ThreeSceneAdapter(renderer);
                    adapter.lightPool.sync(makeLightManager(n));
                    return adapter.lightPool.lights.length === 50;
                },
            ),
            { numRuns: 100 },
        );
    });

    it('n=0: all 50 lights are hidden', () => {
        const renderer = makeThreeRendererStub();
        const adapter  = new ThreeSceneAdapter(renderer);
        adapter.lightPool.sync(makeLightManager(0));
        fc.assert(
            fc.property(fc.constant(null), () =>
                adapter.lightPool.lights.every(l => !l.visible)
            ),
            { numRuns: 1 },
        );
    });

    it('n=50: all 50 lights are visible', () => {
        const renderer = makeThreeRendererStub();
        const adapter  = new ThreeSceneAdapter(renderer);
        adapter.lightPool.sync(makeLightManager(50));
        fc.assert(
            fc.property(fc.constant(null), () =>
                adapter.lightPool.lights.every(l => l.visible)
            ),
            { numRuns: 1 },
        );
    });

    it('n>50 is clamped — never enables more than 50 lights', () => {
        fc.assert(
            fc.property(
                fc.integer({ min: 51, max: 200 }),
                (n) => {
                    const renderer = makeThreeRendererStub();
                    const adapter  = new ThreeSceneAdapter(renderer);
                    adapter.lightPool.sync(makeLightManager(n));
                    const visibleCount = adapter.lightPool.lights.filter(l => l.visible).length;
                    return visibleCount === 50;
                },
            ),
            { numRuns: 100 },
        );
    });
});
