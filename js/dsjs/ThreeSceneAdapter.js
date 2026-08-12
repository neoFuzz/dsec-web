import * as THREE from 'three';
import {dsector} from './dsector.js';
import {matrix4fToThree} from './matrix4fToThree.js';
import {ModelToThreeConverter} from './ModelToThreeConverter.js';
import {CWSYSTEM} from '../CWS/CWSYSTEM.js';

/**
 * Internal light pool — pre-allocates a fixed set of {@link THREE.PointLight} objects
 * and one {@link THREE.AmbientLight} at construction time to avoid per-frame allocation.
 * All lights are added to the scene immediately; unused lights have `visible = false`.
 *
 * Not exported — used exclusively by {@link ThreeSceneAdapter}.
 *
 * @since    1.0.0
 * @access   private
 */
class LightPool {
    /**
     * @param {THREE.Scene} threeScene - The scene to which all lights are added immediately.
     * @param {number} [maxLights=50]  - Maximum number of point lights to pre-allocate.
     */
    constructor(threeScene, maxLights = 50) {
        this.maxLights = maxLights;
        this._folderStack = []; // reused stack for folder traversal — no per-frame allocation

        // Pre-create all point lights, hidden by default
        this.lights = [];
        for (let i = 0; i < maxLights; i++) {
            const light = new THREE.PointLight(0xffffff, 1, 0, 0); // decay=0, attenuation baked into intensity
            light.visible = false;
            threeScene.add(light);
            this.lights.push(light);
        }

        // Single ambient light for scene-wide illumination
        this.ambientLight = new THREE.AmbientLight(0xffffff);
        threeScene.add(this.ambientLight);
    }

    /**
     * Syncs the pool's point lights using world-space positions from the scene's
     * positioned models directly, bypassing the camera-space arrays that
     * `prepareLightsForRendering()` produces (those are for the software renderer).
     *
     * Three.js handles the camera transform internally, so lights must be in world space.
     *
     * @param {dsector.Scene} dsScene - The current game scene.
     */
    syncWorld(dsScene) {
        // Start with static scene lights from the flat buffer (tank coloured lights,
        // main fill light, jewel lights, fading explosion lights).
        const worldLights = dsScene._staticLights;
        let lightCount = Math.min(dsScene._staticLightCount, this.maxLights);

        // Also collect model-embedded lights (visibility="true" only) from positioned
        // models. These drive effects like the laser glow. Transformed to world space
        // by applying the model's world position + rotation.
        for (const pm of dsScene.positionedModels()) {
            if (pm.name() === 'staticLights') continue;
            if (lightCount >= this.maxLights) break;
            const rootFolder = pm.model3DMatrix && pm.model3DMatrix.rootFolder;
            if (!rootFolder) continue;
            const stack = this._folderStack;
            stack.length = 0;
            stack.push(rootFolder);
            while (stack.length > 0 && lightCount < this.maxLights) {
                const folder = stack.pop();
                if (folder.inbuiltLights) {
                    for (const il of folder.inbuiltLights) {
                        if (!il.isOn()) continue;
                        // Transform light local position by the model's rotation + translation
                        let lx = il.x(), ly = il.y(), lz = il.z();
                        if (pm.rotation != null) {
                            const e = pm.rotation.element;
                            const tx = e[0][0]*lx + e[1][0]*ly + e[2][0]*lz;
                            const ty = e[0][1]*lx + e[1][1]*ly + e[2][1]*lz;
                            const tz = e[0][2]*lx + e[1][2]*ly + e[2][2]*lz;
                            lx = tx; ly = ty; lz = tz;
                        }
                        lx += pm.x; ly += pm.y; lz += pm.z;
                        if (lightCount >= worldLights.length) {
                            worldLights.push({ x: lx, y: ly, z: lz, r: il.red(), g: il.green(), b: il.blue() });
                        } else {
                            const wl = worldLights[lightCount];
                            wl.x = lx; wl.y = ly; wl.z = lz;
                            wl.r = il.red(); wl.g = il.green(); wl.b = il.blue();
                        }
                        lightCount++;
                    }
                }
                if (folder.modelFolders) {
                    for (const child of folder.modelFolders) stack.push(child);
                }
            }
        }

        const n = lightCount;
        for (let i = 0; i < n; i++) {
            const light = this.lights[i];
            const wl = worldLights[i];
            light.visible = true;
            // game Z-up → THREE Y-up
            light.position.set(wl.x, wl.z, wl.y);

            const maxC = Math.max(wl.r, wl.g, wl.b);
            if (maxC <= 0) { light.visible = false; continue; }

            light.color.setRGB(wl.r / maxC, wl.g / maxC, wl.b / maxC);

            if (maxC < 10) {
                // Close coloured light (tank, jewel, fading explosion, laser glow).
                light.intensity = maxC * 10;
                light.decay = 2;
                light.distance = 200;
            } else {
                // Distant fill/main light — decay=0 so all polygons get equal fill.
                const dx = wl.x, dy = wl.y, dz = wl.z;
                const distSq = Math.max(1, dx*dx + dy*dy + dz*dz);
                light.intensity = Math.log(1.0 + maxC * 1000.0 / distSq) * 1.9;
                light.decay = 0;
                light.distance = 0;
            }
        }
        for (let i = n; i < this.maxLights; i++) {
            this.lights[i].visible = false;
        }
    }

    /**
     * Syncs the pool's point lights with the current frame's light data from `lightManager`.
     * The first `n = min(numberOfLightsInRenderingScene, maxLights)` lights are made visible
     * and given their position and color; all remaining lights are hidden.
     *
     * @param {dsector.LightManager} lightManager - Current frame light data. No-op if null.
     */
    sync(lightManager) {
        if (lightManager == null) {
            return;
        }
        const n = Math.min(lightManager.numberOfLightsInRenderingScene, this.maxLights);
        for (let i = 0; i < n; i++) {
            const light = this.lights[i];
            light.visible = true;
            light.position.set(
                lightManager.lightCameraSpaceX[i],
                lightManager.lightCameraSpaceY[i],
                lightManager.lightCameraSpaceZ[i]
            );
            light.color.setRGB(
                lightManager.lightRed[i] / 100,
                lightManager.lightGreen[i] / 100,
                lightManager.lightBlue[i] / 100
            );
        }
        for (let i = n; i < this.maxLights; i++) {
            this.lights[i].visible = false;
        }
    }

    /**
     * Syncs the ambient light's color from `lightManager.ambientRed/Green/Blue` (0–100 range).
     * Falls back to a dim white (0.3) when the scene ambient is too low to be visible.
     *
     * @param {dsector.LightManager} lightManager - Current frame light data. No-op if null.
     */
    syncAmbient(lightManager) {
        if (lightManager == null) {
            return;
        }
        // Original: ambientRed/100 ≈ 0.015. Keep that scale directly.
        const r = lightManager.ambientRed   / 100;
        const g = lightManager.ambientGreen / 100;
        const b = lightManager.ambientBlue  / 100;
        this.ambientLight.color.setRGB(r, g, b);
    }
}

/**
 * Bridges `DSReference.scene` (game data model) to the Three.js scene every frame.
 *
 * Each call to {@link ThreeSceneAdapter#update} performs three jobs:
 * 1. **Model diffing** — adds new `THREE.Object3D` entries for newly active
 *    `PositionedModel`s and removes stale ones, keeping `meshMap` in sync.
 * 2. **Camera sync** — applies `dsScene.cameraX/Y/Z` and `cameraRotation` to the
 *    Three.js `PerspectiveCamera`, with a 180° Y correction for the +Z → −Z convention
 *    difference.
 * 3. **Light sync** — delegates to the internal `LightPool` to apply the current frame's
 *    `LightManager` data to the pre-allocated `THREE.PointLight` pool.
 * 4. **Shield sync** — maintains one `THREE.Sprite` per player slot and updates
 *    visibility, opacity, and position each frame.
 *
 * The scene root rotation (`threeScene.rotation.x = -Math.PI/2`) applied in
 * {@link ThreeRenderer} is the **sole** Z-up → Y-up coordinate transform; no per-object
 * Y/Z swaps are ever performed here.
 *
 * @property {Map<string, THREE.Object3D>} meshMap - Active Three.js objects keyed by
 *   `PositionedModel.name()`.
 * @property {LightPool} lightPool - The pre-allocated pool of point lights.
 * @property {Map<number, THREE.Sprite>} shieldSprites - Shield sprites keyed by player
 *   index (0-based). Created lazily on first reference per player slot.
 *
 * @since    1.0.0
 * @access   public
 * @class
 *
 * @memberof dsector
 *
 * @author   neoFuzz
 * @link     https://github.com/neoFuzz/dsec-web
 * @license  AGPLv3
 */
export class ThreeSceneAdapter {
    /**
     * Constructs a new ThreeSceneAdapter.
     *
     * Pulls `threeScene` and `camera` directly from the supplied `ThreeRenderer` so the
     * adapter and renderer always operate on the same scene and camera objects.
     *
     * @param {dsector.ThreeRenderer} threeRenderer - The owning renderer. Must have been
     *   successfully constructed (i.e. `threeRenderer.threeScene` must be non-null).
     */
    constructor(threeRenderer) {
        /** @type {dsector.ThreeRenderer} */
        this.threeRenderer = threeRenderer;

        /** @type {THREE.Scene} */
        this.threeScene = threeRenderer.threeScene;

        /** @type {THREE.PerspectiveCamera} */
        this.camera = threeRenderer.camera;

        /** @type {Map<string, THREE.Object3D>} */
        this.meshMap = new Map();

        /** @type {ModelToThreeConverter} */
        this.modelConverter = new ModelToThreeConverter();

        /** @type {LightPool} */
        this.lightPool = new LightPool(this.threeScene);

        /**
         * Shield sprites, one per player slot (0-based index). Created lazily via
         * {@link ThreeSceneAdapter#initShieldSprite} on the first frame a given slot is
         * encountered.
         *
         * @type {Map<number, THREE.Sprite>}
         */
        this.shieldSprites = new Map();

        this._folderStack = []; // reused stack for syncLensflare folder traversal

        this.initLensflare();
    }

    /**
     * Removes all tracked 3D model objects from the scene and resets caches.
     * Called when transitioning to non-gameplay screens (menus, stats, etc.)
     * to prevent gameplay geometry bleeding through into UI screens.
     */
    clearScene() {
        // Remove every tracked instance from the Three.js scene — check all three
        // structures since the double-buffer swap means objects may live in any of them.
        const toRemove = new Set();
        if (this._prevActiveSet) {
            for (const [, obj] of this._prevActiveSet) toRemove.add(obj);
        }
        if (this._activeSet) {
            for (const [, obj] of this._activeSet) toRemove.add(obj);
        }
        if (this._prevMap) {
            for (const [, obj] of this._prevMap) toRemove.add(obj);
        }
        for (const obj of toRemove) {
            this.threeScene.remove(obj);
        }

        // Reset all tracking state so the next gameplay session starts clean.
        this._prevActiveSet = null;
        this._activeSet     = null;
        this._prevMap       = null;
        this._instanceCache = new WeakMap();
        this._sensorDebugLogged = false;
        this._sensorCache   = null;
        this._sensorPlayers = null;
        this.modelConverter.modelCache.clear(); // force geometry rebuild with correct filtering
        this.meshMap.clear();
    }

    /**
     * Lazily creates and caches a {@link THREE.Sprite} for the given player slot.
     *
     * The sprite uses a {@link THREE.SpriteMaterial} with the shield texture loaded from
     * `assets/images/shield.png`, {@link THREE.AdditiveBlending}, `transparent: true`, and
     * `depthWrite: false`. If texture loading fails the error is logged as a console warning
     * and the sprite is created without a texture map rather than throwing.
     *
     * The sprite is hidden by default (`visible = false`) and added to the scene immediately
     * so it is ready for per-frame updates without scene-graph churn.
     *
     * @param {number} playerIndex - 0-based player slot index.
     * @returns {THREE.Sprite} The sprite for this player slot (newly created or cached).
     */
    initShieldSprite(playerIndex) {
        if (this.shieldSprites.has(playerIndex)) {
            return this.shieldSprites.get(playerIndex);
        }

        const mat = new THREE.SpriteMaterial({
            blending: THREE.AdditiveBlending,
            transparent: true,
            depthWrite: false,
        });

        // Load the shield texture asynchronously; on failure log a warning and continue
        // without a texture (the sprite will still exist and can be made visible/invisible).
        new THREE.TextureLoader().load(
            'assets/images/shield.png',
            (tex) => { mat.map = tex; mat.needsUpdate = true; },
            undefined,
            (err) => { console.warn('ThreeSceneAdapter: shield texture failed', err); }
        );

        const sprite = new THREE.Sprite(mat);
        sprite.visible = false;
        this.threeScene.add(sprite);
        this.shieldSprites.set(playerIndex, sprite);
        return sprite;
    }

    /**
     * Syncs shield sprites for all active players in the game.
     *
     * For each player:
     * - Ensures a sprite exists via {@link ThreeSceneAdapter#initShieldSprite}.
     * - Sets `sprite.visible` to `player.shieldActive()`.
     * - If visible, randomises `sprite.material.opacity` to `0.5 + 0.5 * Math.random()`
     *   (matching the original animated glow effect) and positions the sprite at the
     *   player's world coordinates.
     *
     * If `dsecGame` is not yet initialised (e.g. before the first round starts) the method
     * returns silently.
     *
     * @returns {void}
     */
    syncShields() {
        const dsecGame = dsector.DSReference.dsecGame;
        if (dsecGame == null) {
            return;
        }

        // dsecPlayers is lazily initialized by DSecMainSetupWindow; skip until it's ready
        const setupWindow = dsector.DSReference.dsecMainSetupWindow;
        if (setupWindow == null || setupWindow.dsecPlayers == null) {
            return;
        }

        const count = dsecGame.numberOfPlayers();
        for (let i = 0; i < count; i++) {
            const player = dsecGame.getPlayer(i + 1);
            if (player == null) {
                continue;
            }

            const sprite = this.initShieldSprite(i);
            const active = player.shieldActive();
            sprite.visible = active;

            if (active) {
                sprite.material.opacity = 0.5 + 0.5 * Math.random();
                // Remap game (x, y, z=0) → THREE (x, z=0, y)
                sprite.position.set(player.getX(), 0.0, player.getY());
            }
        }
    }

    /**
     * Loads the three lens-flare textures and attaches a {@link Lensflare} to the first
     * pre-allocated point light (`lightPool.lights[0]`).
     *
     * Called once at construction time. If any texture fails to load a console warning is
     * emitted but the game continues — the `Lensflare` is still attached with whichever
     * textures did succeed (a failed load yields an empty `THREE.Texture` that renders as
     * transparent, so there is no visual corruption).
     *
     * Texture assets expected at:
     * - `assets/images/mediumLensFlare.jpg`
     * - `assets/images/smallLensFlare.jpg`
     * - `assets/images/tinyLensFlare.jpg`
     *
     * @returns {void}
     */
    initLensflare() {
        // Billboard flash sprites — camera-facing quads that mimic the original's
        // 2D lens-flare composite. Three sizes matching the original thresholds:
        //   ambiance > 7500 → medium,  > 5000 → small,  > 3000 → tiny
        const loader = new THREE.TextureLoader();
        const makeSprite = (url, size) => {
            const tex = loader.load(url, undefined, undefined,
                err => console.warn('ThreeSceneAdapter: failed to load', url, err));
            // Use AdditiveBlending so the flash brightens whatever is behind it,
            // matching the original's CWImage.drawUsingBrightnessOverlay compositing.
            const mat = new THREE.SpriteMaterial({
                map: tex,
                blending: THREE.AdditiveBlending,
                transparent: true,
                depthTest: false,
                depthWrite: false,
                opacity: 0,
            });
            const sprite = new THREE.Sprite(mat);
            sprite.scale.set(size, size, 1);
            sprite.visible = false;
            this.threeScene.add(sprite);
            return sprite;
        };

        this._flareMedium = makeSprite('assets/images/mediumLensFlare.jpg', 60);
        this._flareSmall  = makeSprite('assets/images/smallLensFlare.jpg',  35);
        this._flareTiny   = makeSprite('assets/images/tinyLensFlare.jpg',   18);
        // Keep anchor stub so existing guard `if (!this._flareAnchor) return` still works
        this._flareAnchor = new THREE.Object3D();
    }

    /**
     * Per-frame billboard flash update. For each non-static positioned model, sums the
     * contribution of its own model-embedded lights to estimate per-model ambiance.
     * Matches original thresholds: > 7500 medium, > 5000 small, > 3000 tiny.
     */
    syncLensflare(dsScene) {
        if (!this._flareAnchor) return;

        let maxBrightness = 0;
        let brightX = 0, brightY = 0, brightZ = 0;

        // Walk each positioned model's embedded lights to compute ambiance score.
        // This directly mirrors the original: ambiance = max(redN+greenN+blueN) across
        // all lit polygons. Since polygon vertices for weapons/effects are close to the
        // model origin, the embedded light at the model position is the dominant term.
        // Approximate: ambiance ≈ reflectValue * log(1 + lightRGB * 1000/d²) * polygonColor
        // For a self-lit model (laser: lightRed=0.9 at d=45 above centroid):
        //   lightDim = 1000/45² = 0.494
        //   log(1 + 0.9*0.494) = log(1.44) = 0.366
        //   rLevel ≈ 3.8 * 0.366 = 1.39
        //   redN = 197 * (1.39 + 0.015) ≈ 277 → colorFactor ≈ 800+ per polygon
        // Summing over 6 polygons * 3 channels → ambiance several thousand → above 3000.
        // Rather than replicating all of that, directly use the sum of embedded light
        // values scaled by 1000/d² as a proxy.
        for (const pm of dsScene.positionedModels()) {
            if (pm.name() === 'staticLights') continue;
            const rootFolder = pm.model3DMatrix && pm.model3DMatrix.rootFolder;
            if (!rootFolder) continue;

            let pmBrightness = 0;
            const stack = this._folderStack;
            stack.length = 0;
            stack.push(rootFolder);
            while (stack.length > 0) {
                const folder = stack.pop();
                if (folder.inbuiltLights) {
                    for (const il of folder.inbuiltLights) {
                        if (!il.isOn()) continue;
                        // Distance from light (in model-local space) to model centroid (origin)
                        const lx = il.x(), ly = il.y(), lz = il.z();
                        const dSq = Math.max(1, lx*lx + ly*ly + lz*lz);
                        const lightDim = 1000 / dSq;
                        // Approximate polygon output: polygonColor(150) * reflectValue(3.8) *
                        // log(1 + channel * lightDim) * 3 channels * N polygons
                        // Simplified to: (r+g+b) * lightDim * 600  (empirical scale)
                        pmBrightness += (il.red() + il.green() + il.blue()) * lightDim * 600;
                    }
                }
                if (folder.modelFolders) {
                    for (const c of folder.modelFolders) stack.push(c);
                }
            }

            if (pmBrightness > maxBrightness) {
                maxBrightness = pmBrightness;
                brightX = pm.x; brightY = pm.y; brightZ = pm.z;
            }
        }

        // Position all sprites at the brightest model, show/hide by threshold
        if (maxBrightness > 7500) {
            this._flareMedium.position.set(brightX, brightZ, brightY);
            this._flareMedium.material.opacity = Math.min(1, 0.4 + (maxBrightness - 7500) / 7500) * (0.5 + 0.5 * Math.random());
            this._flareMedium.visible = true;
            this._flareSmall.visible  = false;
            this._flareTiny.visible   = false;
        } else if (maxBrightness > 5000) {
            this._flareSmall.position.set(brightX, brightZ, brightY);
            this._flareSmall.material.opacity = Math.min(1, 0.2 + (maxBrightness - 5000) / 5000) * (0.5 + 0.5 * Math.random());
            this._flareSmall.visible  = true;
            this._flareMedium.visible = false;
            this._flareTiny.visible   = false;
        } else if (maxBrightness > 3000) {
            this._flareTiny.position.set(brightX, brightZ, brightY);
            this._flareTiny.material.opacity = Math.min(1, (maxBrightness - 3000) / 3000) * (0.5 + 0.5 * Math.random());
            this._flareTiny.visible   = true;
            this._flareMedium.visible = false;
            this._flareSmall.visible  = false;
        } else {
            this._flareMedium.visible = false;
            this._flareSmall.visible  = false;
            this._flareTiny.visible   = false;
        }
    }

    /**
     * Updates the Three.js scene to reflect the current state of `dsScene`.
     *
     * Steps performed on each call:
     * 1. Build `activeNames` from `dsScene.positionedModels()`.
     * 2. For each positioned model: add to scene + `meshMap` if new; apply its transform matrix.
     * 3. Remove stale objects from scene + `meshMap`.
     * 4. Sync the camera via {@link ThreeSceneAdapter#syncCamera}.
     * 5. Sync point lights and ambient light via {@link LightPool#sync} and
     *    {@link LightPool#syncAmbient}.
     * 6. Sync shield sprites via {@link ThreeSceneAdapter#syncShields}.
     * 7. Draw sensor overlays via {@link ThreeSceneAdapter#syncSensors}.
     *
     * @param {dsector.Scene} dsScene - The current game scene.
     */
    update(dsScene) {
        const positionedModels = dsScene.positionedModels();

        // _instanceCache: WeakMap<PositionedModel, THREE.Group>
        // Persistent across frames — same PositionedModel objects are reused each frame.
        if (!this._instanceCache) this._instanceCache = new WeakMap();

        // _activeSet: Map<PositionedModel, THREE.Group> for current frame.
        // Used to diff against previous frame and remove destroyed objects.
        // Reuse a persistent Map to avoid per-frame allocation
        if (!this._activeSet) this._activeSet = new Map();
        const activeSet = this._activeSet;
        activeSet.clear();

        // Reuse a persistent Matrix4 for transform application
        if (!this._tmpMatrix) this._tmpMatrix = new THREE.Matrix4();
        const tmpM = this._tmpMatrix;

        for (const pm of positionedModels) {
            let instance = this._instanceCache.get(pm);

            if (!instance) {
                // First time seeing this PositionedModel — build and cache its scene node.
                let sharedGeom;
                try {
                    sharedGeom = this.modelConverter.convert(pm.model3DMatrix);
                } catch (e) {
                    console.warn('ThreeSceneAdapter: convert failed for', pm.name(), e);
                    sharedGeom = new THREE.Group();
                }
                // Clone preserves independent transform; typed arrays are shared (no duplication).
                instance = new THREE.Group();
                instance.add(sharedGeom.clone());
                this._instanceCache.set(pm, instance);
                this.threeScene.add(instance);
            }

            activeSet.set(pm, instance);

            // Apply world transform each frame (position/rotation change every tick).
            if (pm.rotation != null) {
                const e = pm.rotation.element; // e[col][row], game Z-up space
                // C*M*C^-1 conjugation: swap rows 1↔2, swap cols 1↔2
                tmpM.set(
                     e[0][0],  e[2][0],  e[1][0],  pm.x,
                     e[0][2],  e[2][2],  e[1][2],  pm.z,
                     e[0][1],  e[2][1],  e[1][1],  pm.y,
                     0,        0,        0,         1
                );
            } else {
                tmpM.makeTranslation(pm.x, pm.z, pm.y);
            }
            instance.matrix.copy(tmpM);
            instance.matrixAutoUpdate = false;
            instance.matrixWorldNeedsUpdate = true;
        }

        // Remove objects that were in the previous frame but not this one.
        // Double-buffer the Maps: swap activeSet ↔ _prevMap to avoid per-frame allocation.
        if (this._prevActiveSet) {
            for (const [pm, obj] of this._prevActiveSet) {
                if (!activeSet.has(pm)) {
                    this.threeScene.remove(obj);
                }
            }
        }
        // Swap: current activeSet becomes prev; old prev Map gets cleared next frame.
        if (!this._prevMap) this._prevMap = new Map();
        const tmp = this._prevMap;
        this._prevMap = activeSet;         // becomes prev for next frame
        this._activeSet = tmp;             // will be cleared at start of next frame
        this._prevActiveSet = this._prevMap;

        this.syncCamera(dsScene);

        this.lightPool.syncWorld(dsScene);
        this.lightPool.syncAmbient(dsScene.lightManager);
        this.syncShields();
        this.syncLensflare(dsScene);
        this.syncSensors();
    }

    /**
     * Updates the persistent cache entry for a sensor slot.
     * Stores the sensor definition (player-relative parameters) so the triangle
     * can be recomputed from the player's current position every frame, keeping
     * it locked to the tank as it moves between sensor evaluations.
     *
     * @param {object}  player      - The DSecPlayer instance that owns this sensor.
     * @param {number}  sensorIndex - The sensor slot number (1-16).
     * @param {number}  ap          - Sensor angle offset (radians).
     * @param {number}  va          - Sensor length.
     * @param {number}  vv          - Sensor width.
     * @param {number}  m           - Parallel offset from player.
     * @param {number}  cSin        - Perpendicular offset from player.
     * @param {boolean} triggered   - True if the sensor detected something this tick.
     */
    queueSensorTriangle(player, sensorIndex, ap, va, vv, m, cSin, triggered) {
        if (!this._sensorCache) this._sensorCache = new WeakMap();
        let playerMap = this._sensorCache.get(player);
        if (!playerMap) {
            playerMap = new Map();
            this._sensorCache.set(player, playerMap);
            if (!this._sensorPlayers) this._sensorPlayers = new Set();
            this._sensorPlayers.add({ player, playerMap });
        }
        playerMap.set(sensorIndex, { ap, va, vv, m, cSin, triggered });
    }

    /**
     * Removes all cached sensor entries for a given player.
     * Called when a player is destroyed so their sensors stop rendering.
     *
     * @param {object} player - The DSecPlayer instance.
     */
    clearSensorCache(player) {
        if (!this._sensorCache) return;
        if (this._sensorPlayers) {
            for (const entry of this._sensorPlayers) {
                if (entry.player === player) {
                    this._sensorPlayers.delete(entry);
                    break;
                }
            }
        }
        this._sensorCache.delete(player);
    }

    /**
     * Draws all queued sensor triangles onto the GUI canvas overlay as 2D screen-space shapes,
     * then clears the queue for the next frame.
     *
     * Each sensor triangle is projected from game world space (Z-up, XY plane at Z=0) to
     * screen space using the Three.js camera. Green = idle (no detection), red = triggered.
     * Fill is semi-transparent; a solid outline at reduced opacity provides shape definition.
     *
     * Runs after {@link ThreeSceneAdapter#syncCamera} so the camera is up to date.
     */
    syncSensors() {
        const players = this._sensorPlayers;
        if (!players || players.size === 0) return;

        const ctx = this.threeRenderer.guiCtx;
        if (!ctx) return;

        this.camera.updateMatrixWorld(true);

        if (!this._vpMatrix) this._vpMatrix = new THREE.Matrix4();
        if (!this._projVec)  this._projVec  = new THREE.Vector3();
        this._vpMatrix.multiplyMatrices(
            this.camera.projectionMatrix,
            this.camera.matrixWorldInverse
        );

        const W = 800, H = 600;
        const vp = this._vpMatrix;
        const v  = this._projVec;

        const project = (wx, wy) => {
            v.set(wx, 0, wy);
            v.applyMatrix4(vp);
            return {
                sx: ( v.x + 1) * 0.5 * W,
                sy: (-v.y + 1) * 0.5 * H,
                behind: v.z < -1 || v.z > 1,
            };
        };

        ctx.save();
        for (const { player, playerMap } of players) {
            // Recompute world-space vertices from the player's current position/angle
            // every frame so sensors track the tank smoothly between evaluations.
            const angle   = player.getAngle();
            const playerX = player.getX();
            const playerY = player.getY();

            for (const sensor of playerMap.values()) {
                const anglePos = angle + sensor.ap;
                const vX = playerX + sensor.m * Math.cos(angle) - sensor.cSin * Math.sin(angle);
                const vY = playerY + sensor.m * Math.sin(angle) + sensor.cSin * Math.cos(angle);
                const angleVX = vX + Math.cos(anglePos) * sensor.va;
                const angleVY = vY + Math.sin(anglePos) * sensor.va;

                const p1 = project(vX, vY);
                const p2 = project(angleVX + Math.sin(anglePos) * sensor.vv / 2.0,
                                   angleVY - Math.cos(anglePos) * sensor.vv / 2.0);
                const p3 = project(angleVX - Math.sin(anglePos) * sensor.vv / 2.0,
                                   angleVY + Math.cos(anglePos) * sensor.vv / 2.0);

                if (p1.behind || p2.behind || p3.behind) continue;

                ctx.beginPath();
                ctx.moveTo(p1.sx, p1.sy);
                ctx.lineTo(p2.sx, p2.sy);
                ctx.lineTo(p3.sx, p3.sy);
                ctx.closePath();

                if (sensor.triggered) {
                    ctx.fillStyle   = 'rgba(255, 40, 40, 0.25)';
                    ctx.strokeStyle = 'rgba(255, 40, 40, 0.7)';
                } else {
                    ctx.fillStyle   = 'rgba(40, 255, 40, 0.15)';
                    ctx.strokeStyle = 'rgba(40, 255, 40, 0.5)';
                }
                ctx.fill();
                ctx.lineWidth = 1;
                ctx.stroke();
            }
        }
        ctx.restore();

        this.threeRenderer.guiTexture.needsUpdate = true;
    }

    /**
     * Syncs the Three.js `PerspectiveCamera` with the game's camera state for the current frame.
     *
     * - Sets `camera.position` from `dsScene.cameraX/Y/Z` directly (no Y/Z swap — the scene
     *   root rotation handles the coordinate-system mapping).
     * - Converts `dsScene.cameraRotation` via `matrix4fToThree()` and applies it with a 180°
     *   Y-rotation to correct the +Z → −Z looking-direction difference.
     * - If `cameraRotation` is null or non-invertible, the orientation update is skipped and
     *   the camera retains its last valid orientation.
     * - Applies `perspectiveViewFlipX$()` / `perspectiveViewFlipY$()` flags to the projection
     *   matrix when either flag is `-1`.
     *
     * @param {dsector.Scene} dsScene - The current game scene.
     */
    syncCamera(dsScene) {
        // Game world is Z-up; Three.js is Y-up.
        // Remap camera position: THREE X = game X, THREE Y = game Z, THREE Z = -game Y
        this.camera.position.set(dsScene.cameraX, dsScene.cameraZ, dsScene.cameraY);

        // Guard: skip orientation update if cameraRotation is not yet set
        if (dsScene.cameraRotation == null) {
            return;
        }

        const e = dsScene.cameraRotation.element; // e[col][row], game space

        // Derive look-direction and up-vector directly from the game's cameraRotation columns.
        // Column 2 of cameraRotation = camera forward direction in game world space.
        // Column 1 of cameraRotation = camera up direction in game world space.
        // Remap game (x,y,z) → THREE (x,z,y).

        const fwdX = e[2][0], fwdY = e[2][1], fwdZ = e[2][2];  // game forward (col 2)

        // THREE camera position (already set above)
        const camTX = dsScene.cameraX, camTY = dsScene.cameraZ, camTZ = dsScene.cameraY;

        // Look-at target: camera_pos + forward (in THREE space)
        const targetX = camTX + fwdX;
        const targetY = camTY + fwdZ;   // game Z → THREE Y
        const targetZ = camTZ + fwdY;   // game Y → THREE Z

        // Determine camera up in THREE space.
        // Use game +Z (THREE +Y) as the default world-up reference.
        // When the camera is looking nearly straight up/down along THREE Y, fall back
        // to game -Y (THREE -Z) to avoid gimbal lock.
        const fwdThreeY = fwdZ; // game Z component → THREE Y
        const absForwardY = Math.abs(fwdThreeY);

        let upThreeX, upThreeY, upThreeZ;
        if (absForwardY > 0.9) {
            // Camera looking mostly along THREE Y (overhead or straight up) — use game -Y as up
            // which maps to THREE -Z, matching the original overhead camera behavior.
            const upGameCol = e[1]; // column 1 of cameraRotation (camera's Y axis in world)
            upThreeX = upGameCol[0];
            upThreeY = upGameCol[2]; // game Z → THREE Y
            upThreeZ = upGameCol[1]; // game Y → THREE Z
        } else {
            // Use world up (game +Z = THREE +Y) as the reference
            upThreeX = 0; upThreeY = 1; upThreeZ = 0;
        }

        this.camera.up.set(upThreeX, upThreeY, upThreeZ);
        this.camera.lookAt(targetX, targetY, targetZ);

        // Debug: log camera state once every 300 frames
        var debug = false;
        if (debug) {
            if (!this._camDebugFrame) this._camDebugFrame = 0;
            if (++this._camDebugFrame % 300 === 0) {
                const dir = new THREE.Vector3(0,0,-1).applyQuaternion(this.camera.quaternion);
                const up  = new THREE.Vector3(0,1, 0).applyQuaternion(this.camera.quaternion);
                console.log(`[cam] pos=(${this.camera.position.x.toFixed(1)},${this.camera.position.y.toFixed(1)},${this.camera.position.z.toFixed(1)}) ` +
                    `fwd=(${dir.x.toFixed(2)},${dir.y.toFixed(2)},${dir.z.toFixed(2)}) ` +
                    `up=(${up.x.toFixed(2)},${up.y.toFixed(2)},${up.z.toFixed(2)}) ` +
                    `gameRot diag=[${e[0][0].toFixed(2)},${e[1][1].toFixed(2)},${e[2][2].toFixed(2)}]`);
            }
        }

        // Handle perspective flip flags
        const flipX = CWSYSTEM.Environment.perspectiveViewFlipX$();
        const flipY = CWSYSTEM.Environment.perspectiveViewFlipY$();
        if (flipX !== 1 || flipY !== 1) {
            this.camera.updateProjectionMatrix();
            this.camera.projectionMatrix.elements[0] *= flipX;
            this.camera.projectionMatrix.elements[5] *= flipY;
            this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
        }
    }
}

