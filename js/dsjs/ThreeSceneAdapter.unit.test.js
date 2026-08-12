/**
 * Unit tests for ThreeSceneAdapter — covering gaps not addressed by the
 * property tests: syncAmbient, syncCamera guards, light color/position values,
 * and initShieldSprite caching.
 */
import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Mocks (same as property test file)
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

vi.mock('three', async (importOriginal) => {
    const THREE = await importOriginal();
    class NoopTextureLoader {
        load() { return new THREE.Texture(); }
    }
    return { ...THREE, TextureLoader: NoopTextureLoader };
});

const { ThreeSceneAdapter } = await import('./ThreeSceneAdapter.js');

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function identityMatrix4f() {
    const e = Array.from({ length: 4 }, (_, ci) =>
        Array.from({ length: 4 }, (_, ri) => (ci === ri ? 1 : 0))
    );
    return { element: e, inverse: () => ({ element: e }) };
}

function makeThreeRendererStub() {
    const scene  = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(73.7, 800 / 600, 0.1, 10000);
    return { threeScene: scene, camera };
}

function makeScene(overrides = {}) {
    return {
        positionedModels: () => [],
        cameraX: 0, cameraY: 0, cameraZ: 0,
        cameraRotation: identityMatrix4f(),
        lightManager: {
            numberOfLightsInRenderingScene: 0,
            lightCameraSpaceX: [], lightCameraSpaceY: [], lightCameraSpaceZ: [],
            lightRed: [], lightGreen: [], lightBlue: [],
            ambientRed: 0, ambientGreen: 0, ambientBlue: 0,
            prepareLightsForRendering: () => {},
        },
        ...overrides,
    };
}

function makeLightManager(n, { r = 50, g = 50, b = 50, ax = 10, ay = 10, az = 10,
                                ambR = 20, ambG = 30, ambB = 40 } = {}) {
    return {
        numberOfLightsInRenderingScene: n,
        lightCameraSpaceX: Array.from({ length: n }, (_, i) => ax + i),
        lightCameraSpaceY: Array.from({ length: n }, (_, i) => ay + i),
        lightCameraSpaceZ: Array.from({ length: n }, (_, i) => az + i),
        lightRed:   Array(n).fill(r),
        lightGreen: Array(n).fill(g),
        lightBlue:  Array(n).fill(b),
        ambientRed: ambR, ambientGreen: ambG, ambientBlue: ambB,
    };
}

// ---------------------------------------------------------------------------
// LightPool: color and position values
// ---------------------------------------------------------------------------

describe('LightPool.sync — color and position values', () => {
    it('sets light color to lightRed/Green/Blue divided by 100', () => {
        const renderer = makeThreeRendererStub();
        const adapter  = new ThreeSceneAdapter(renderer);
        const lm = makeLightManager(3, { r: 80, g: 40, b: 60 });
        adapter.lightPool.sync(lm);

        for (let i = 0; i < 3; i++) {
            const light = adapter.lightPool.lights[i];
            expect(light.color.r).toBeCloseTo(80 / 100, 5);
            expect(light.color.g).toBeCloseTo(40 / 100, 5);
            expect(light.color.b).toBeCloseTo(60 / 100, 5);
        }
    });

    it('sets light position from lightCameraSpaceX/Y/Z', () => {
        const renderer = makeThreeRendererStub();
        const adapter  = new ThreeSceneAdapter(renderer);
        const lm = makeLightManager(2, { ax: 100, ay: 200, az: 300 });
        adapter.lightPool.sync(lm);

        expect(adapter.lightPool.lights[0].position.x).toBeCloseTo(100, 5);
        expect(adapter.lightPool.lights[0].position.y).toBeCloseTo(200, 5);
        expect(adapter.lightPool.lights[0].position.z).toBeCloseTo(300, 5);
        expect(adapter.lightPool.lights[1].position.x).toBeCloseTo(101, 5);
        expect(adapter.lightPool.lights[1].position.y).toBeCloseTo(201, 5);
        expect(adapter.lightPool.lights[1].position.z).toBeCloseTo(301, 5);
    });

    it('is a no-op when lightManager is null', () => {
        const renderer = makeThreeRendererStub();
        const adapter  = new ThreeSceneAdapter(renderer);
        // Should not throw
        expect(() => adapter.lightPool.sync(null)).not.toThrow();
        // All lights stay hidden
        expect(adapter.lightPool.lights.every(l => !l.visible)).toBe(true);
    });
});

// ---------------------------------------------------------------------------
// LightPool.syncAmbient
// ---------------------------------------------------------------------------

describe('LightPool.syncAmbient', () => {
    it('sets ambient light color from ambientRed/Green/Blue divided by 100', () => {
        const renderer = makeThreeRendererStub();
        const adapter  = new ThreeSceneAdapter(renderer);
        const lm = makeLightManager(0, { ambR: 60, ambG: 80, ambB: 20 });
        adapter.lightPool.syncAmbient(lm);

        expect(adapter.lightPool.ambientLight.color.r).toBeCloseTo(60 / 100, 5);
        expect(adapter.lightPool.ambientLight.color.g).toBeCloseTo(80 / 100, 5);
        // 20 > 15 floor → pass through
        expect(adapter.lightPool.ambientLight.color.b).toBeCloseTo(20 / 100, 5);
    });

    it('clamps ambient below 15 to the 15-floor minimum', () => {
        const renderer = makeThreeRendererStub();
        const adapter  = new ThreeSceneAdapter(renderer);
        const lm = makeLightManager(0, { ambR: 0, ambG: 0, ambB: 0 });
        adapter.lightPool.syncAmbient(lm);

        expect(adapter.lightPool.ambientLight.color.r).toBeCloseTo(0.15, 5);
        expect(adapter.lightPool.ambientLight.color.g).toBeCloseTo(0.15, 5);
        expect(adapter.lightPool.ambientLight.color.b).toBeCloseTo(0.15, 5);
    });

    it('handles full intensity (100) without clipping', () => {
        const renderer = makeThreeRendererStub();
        const adapter  = new ThreeSceneAdapter(renderer);
        const lm = makeLightManager(0, { ambR: 100, ambG: 100, ambB: 100 });
        adapter.lightPool.syncAmbient(lm);

        expect(adapter.lightPool.ambientLight.color.r).toBeCloseTo(1.0, 5);
        expect(adapter.lightPool.ambientLight.color.g).toBeCloseTo(1.0, 5);
        expect(adapter.lightPool.ambientLight.color.b).toBeCloseTo(1.0, 5);
    });

    it('is a no-op when lightManager is null', () => {
        const renderer = makeThreeRendererStub();
        const adapter  = new ThreeSceneAdapter(renderer);
        expect(() => adapter.lightPool.syncAmbient(null)).not.toThrow();
    });
});

// ---------------------------------------------------------------------------
// syncCamera edge cases
// ---------------------------------------------------------------------------

describe('ThreeSceneAdapter.syncCamera', () => {
    it('sets camera position from cameraX/Y/Z remapped to Y-up', () => {
        const renderer = makeThreeRendererStub();
        const adapter  = new ThreeSceneAdapter(renderer);
        adapter.syncCamera(makeScene({ cameraX: 10, cameraY: 20, cameraZ: 30 }));

        // Z-up → Y-up: THREE.X = game.X, THREE.Y = game.Z, THREE.Z = game.Y
        expect(adapter.camera.position.x).toBeCloseTo(10, 5);
        expect(adapter.camera.position.y).toBeCloseTo(30, 5);
        expect(adapter.camera.position.z).toBeCloseTo(20, 5);
    });

    it('skips rotation update when cameraRotation is null', () => {
        const renderer = makeThreeRendererStub();
        const adapter  = new ThreeSceneAdapter(renderer);

        // Record initial quaternion
        const qBefore = adapter.camera.quaternion.clone();

        adapter.syncCamera(makeScene({ cameraRotation: null }));

        // Quaternion must be unchanged
        expect(adapter.camera.quaternion.x).toBeCloseTo(qBefore.x, 5);
        expect(adapter.camera.quaternion.y).toBeCloseTo(qBefore.y, 5);
        expect(adapter.camera.quaternion.z).toBeCloseTo(qBefore.z, 5);
        expect(adapter.camera.quaternion.w).toBeCloseTo(qBefore.w, 5);
    });

    it('skips rotation update when cameraRotation.inverse() returns null', () => {
        const renderer = makeThreeRendererStub();
        const adapter  = new ThreeSceneAdapter(renderer);

        const qBefore = adapter.camera.quaternion.clone();

        // A singular (non-invertible) rotation stub
        const singularRotation = {
            element: Array.from({ length: 4 }, () => Array(4).fill(0)),
            inverse: () => null,
        };

        adapter.syncCamera(makeScene({ cameraRotation: singularRotation }));

        expect(adapter.camera.quaternion.x).toBeCloseTo(qBefore.x, 5);
        expect(adapter.camera.quaternion.y).toBeCloseTo(qBefore.y, 5);
        expect(adapter.camera.quaternion.z).toBeCloseTo(qBefore.z, 5);
        expect(adapter.camera.quaternion.w).toBeCloseTo(qBefore.w, 5);
    });

    it('still updates camera position even when rotation is skipped', () => {
        const renderer = makeThreeRendererStub();
        const adapter  = new ThreeSceneAdapter(renderer);
        adapter.syncCamera(makeScene({ cameraX: 5, cameraY: 6, cameraZ: 7, cameraRotation: null }));

        // Z-up → Y-up remap: THREE.Z = game.Y
        expect(adapter.camera.position.x).toBeCloseTo(5, 5);
        expect(adapter.camera.position.y).toBeCloseTo(7, 5);
        expect(adapter.camera.position.z).toBeCloseTo(6, 5);
    });
});

// ---------------------------------------------------------------------------
// initShieldSprite — lazy creation and caching
// ---------------------------------------------------------------------------

describe('ThreeSceneAdapter.initShieldSprite', () => {
    it('creates a THREE.Sprite for a new player slot', () => {
        const renderer = makeThreeRendererStub();
        const adapter  = new ThreeSceneAdapter(renderer);
        const sprite   = adapter.initShieldSprite(0);
        expect(sprite).toBeInstanceOf(THREE.Sprite);
    });

    it('returns the same Sprite instance on repeated calls (cache hit)', () => {
        const renderer = makeThreeRendererStub();
        const adapter  = new ThreeSceneAdapter(renderer);
        const sprite1  = adapter.initShieldSprite(0);
        const sprite2  = adapter.initShieldSprite(0);
        expect(sprite1).toBe(sprite2);
    });

    it('creates independent sprites for different player slots', () => {
        const renderer = makeThreeRendererStub();
        const adapter  = new ThreeSceneAdapter(renderer);
        const sprite0  = adapter.initShieldSprite(0);
        const sprite1  = adapter.initShieldSprite(1);
        expect(sprite0).not.toBe(sprite1);
    });

    it('new sprite starts hidden (visible = false)', () => {
        const renderer = makeThreeRendererStub();
        const adapter  = new ThreeSceneAdapter(renderer);
        const sprite   = adapter.initShieldSprite(2);
        expect(sprite.visible).toBe(false);
    });

    it('sprite is added to shieldSprites map', () => {
        const renderer = makeThreeRendererStub();
        const adapter  = new ThreeSceneAdapter(renderer);
        adapter.initShieldSprite(3);
        expect(adapter.shieldSprites.has(3)).toBe(true);
    });
});
