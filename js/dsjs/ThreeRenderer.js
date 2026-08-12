import * as THREE from 'three';
import {dsector} from './dsector.js';

/**
 * Builds a static {@link THREE.Points} object from an existing {@link dsector.Starfield}.
 *
 * Each star's position is read directly from `starfield.star[i].x/y/z` and packed into a
 * single `Float32Array` that is uploaded to the GPU once. Because the camera drives all
 * apparent star movement, no per-frame updates to the geometry are needed.
 *
 * @param {dsector.Starfield} starfield - The existing Starfield instance, typically
 *   obtained from `DSReference.renderer.starfield`.
 * @returns {THREE.Points} A static `THREE.Points` object ready to be added to the scene.
 *
 * @example
 * const stars = buildStarfield(DSReference.renderer.starfield);
 * DSReference.threeRenderer.threeScene.add(stars);
 *
 * @since    1.0.0
 * @access   public
 *
 * @memberof dsector
 */
export function buildStarfield(starfield) {
    const n = starfield.numberOfStars;

    // Normalize star positions to unit vectors, then scale to just inside far plane.
    // Stars are at game position 1e21 — we use them as direction vectors only.
    // Scale to 9000 units (just inside the 10000 far plane) so they aren't clipped.
    const STAR_RADIUS = 9000;

    const positions = new Float32Array(n * 3);
    const colors    = new Float32Array(n * 3);

    for (let i = 0; i < n; i++) {
        const star = starfield.star[i];
        // Normalize the direction vector
        const len = Math.sqrt(star.x * star.x + star.y * star.y + star.z * star.z) || 1;
        const nx = star.x / len, ny = star.y / len, nz = star.z / len;

        // Remap game Z-up → THREE Y-up: (x, y, z) → (x, z, y)
        positions[i * 3]     = nx * STAR_RADIUS;
        positions[i * 3 + 1] = nz * STAR_RADIUS;  // game z → THREE y
        positions[i * 3 + 2] = ny * STAR_RADIUS;  // game y → THREE z

        // Initial color — matches original drawStarfield color formula:
        // colorValue = dist + random(0..60), then per-channel offsets rr/rg/rb = random(1..59)
        // cv (viewport edge dimming) is not applicable for static GPU geometry, so omitted.
        const dist = (Math.pow(i % 5, 2.8) | 0);
        const colorValue = dist + Math.floor(Math.random() * 60);
        const rr = Math.floor(Math.random() * 59) + 1;
        const rg = Math.floor(Math.random() * 59) + 1;
        const rb = Math.floor(Math.random() * 59) + 1;
        colors[i * 3]     = Math.min(255, colorValue + rr) / 255;
        colors[i * 3 + 1] = Math.min(255, colorValue + rg) / 255;
        colors[i * 3 + 2] = Math.min(255, colorValue + rb) / 255;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color',    new THREE.BufferAttribute(colors, 3));

    const material = new THREE.PointsMaterial({
        vertexColors:    true,
        size:            2.0,
        sizeAttenuation: false,
        depthWrite:      false,   // stars behind everything
    });

    const points = new THREE.Points(geometry, material);
    // Store reference to twinkle array for per-frame updates
    points.userData.twinkle  = starfield.twinkle;
    points.userData.numStars = n;
    return points;
}

/**
 * Owns the {@link THREE.WebGLRenderer}, the {@link THREE.PerspectiveCamera}, and the root
 * {@link THREE.Scene} for the Three.js GPU rendering pipeline. Exposed on
 * `DSReference.threeRenderer` and called once per frame by `DSMain.loop()`.
 *
 * The scene root is rotated by `-Math.PI / 2` around X so that the game's Z-up coordinate
 * system maps correctly to Three.js's Y-up convention. This rotation is the **sole** place
 * the coordinate-system transform is applied; no per-object Y/Z swaps should ever be used.
 *
 * @property {THREE.WebGLRenderer} renderer - The underlying WebGL renderer.
 * @property {THREE.Scene}         threeScene - The root Three.js scene.
 * @property {THREE.PerspectiveCamera} camera - Perspective camera matching the software
 *   renderer's focal-length-derived FOV of 73.7°.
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
export class ThreeRenderer {
    /**
     * Constructs a new ThreeRenderer.
     *
     * Looks up `<canvas id="threeCanvas">` in the DOM. If the element is absent, queues a
     * descriptive error via `DSReference.alertManager.messageQueued()` and returns early
     * without creating any Three.js objects.
     */
    constructor() {
        const canvasEl = document.getElementById('threeCanvas');
        if (canvasEl == null) {
            dsector.DSReference.alertManager.messageQueued(
                "Error in ThreeRenderer constructor: <canvas id=\"threeCanvas\"> was not found in the DOM."
            );
            return;
        }

        /** @type {THREE.WebGLRenderer} */
        this.renderer = new THREE.WebGLRenderer({ canvas: canvasEl, antialias: true });
        this.renderer.setSize(800, 600);
        this.renderer.autoClear = false;

        /** @type {THREE.Scene} */
        this.threeScene = new THREE.Scene();

        /** @type {THREE.PerspectiveCamera} */
        this.camera = new THREE.PerspectiveCamera(73.7, 800 / 600, 0.1, 10000);

        // --- GUI overlay (rendered on top of the 3D scene each frame) ---
        // An offscreen canvas receives the VirtualScreen ImageData each frame.
        // It is uploaded to a CanvasTexture and drawn as a fullscreen quad.
        this.guiCanvas = document.createElement('canvas');
        this.guiCanvas.width  = 800;
        this.guiCanvas.height = 600;
        this.guiCtx = this.guiCanvas.getContext('2d', { alpha: true });

        this.guiTexture = new THREE.CanvasTexture(this.guiCanvas);
        this.guiTexture.minFilter = THREE.LinearFilter;
        this.guiTexture.premultiplyAlpha = false;  // GUI pixels are NOT premultiplied

        const guiMat = new THREE.MeshBasicMaterial({
            map: this.guiTexture,
            transparent: true,
            depthTest:  false,
            depthWrite: false,
        });
        const guiMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), guiMat);
        guiMesh.renderOrder = 999;

        this.overlayScene  = new THREE.Scene();
        this.overlayCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
        this.overlayScene.add(guiMesh);

        // Fade-in overlay: a black quad that becomes transparent over the fade duration.
        this._fadeMat = new THREE.MeshBasicMaterial({
            color: 0x000000,
            transparent: true,
            depthTest:   false,
            depthWrite:  false,
            opacity:     1,
        });
        const fadeMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this._fadeMat);
        fadeMesh.renderOrder = 1000; // above GUI (999) — must cover everything during fade
        this.overlayScene.add(fadeMesh);
        this._fadeMat.opacity = 0;  // invisible by default

        this._fadeStartTime = 0;
        this._fadeDuration  = 0;
    }

    /**
     * Renders the Three.js scene to the back canvas (`<canvas id="threeCanvas">`).
     * Called once per frame by `DSMain.loop()`, after `ThreeSceneAdapter.update()`.
     */
    render() {
        if (this.renderer == null) {
            return;
        }

        // Update twinkling stars: only update twinkle stars (30% of total), 10% chance each
        // Non-twinkle stars keep their last color — no need to rewrite every frame.
        if (this.starPoints && this.starPoints.visible) {
            const colorAttr = this.starPoints.geometry.getAttribute('color');
            const twinkle   = this.starPoints.userData.twinkle;
            const n         = this.starPoints.userData.numStars;
            let dirty = false;
            for (let i = 0; i < n; i++) {
                if (!twinkle[i]) continue; // skip non-twinkle stars (70% of 15k skipped)
                if (Math.random() > 0.1) continue; // only update ~10% of twinkle stars
                const dist = (Math.pow(i % 5, 2.8) | 0);
                const base = dist / 3 | 0;
                // Original: each channel gets its own independent rand(0..30) — dim twinkle
                colorAttr.setXYZ(i,
                    Math.min(1, (base + Math.random() * 30) / 255),
                    Math.min(1, (base + Math.random() * 30) / 255),
                    Math.min(1, (base + Math.random() * 30) / 255));
                dirty = true;
            }
            if (dirty) colorAttr.needsUpdate = true;
        }

        // 1. Render the 3D scene
        this.renderer.clear();
        this.renderer.render(this.threeScene, this.camera);
        // 2. Composite the fade + GUI overlay on top without clearing depth
        this.renderer.clearDepth();
        // Animate fade-in: fade from black (opacity=1) to transparent (opacity=0)
        if (this._fadeDuration > 0) {
            const elapsed = Date.now() - this._fadeStartTime;
            const t = Math.min(elapsed / this._fadeDuration, 1.0);
            this._fadeMat.opacity = Math.pow(1 - t, 1.5);
            if (t >= 1.0) this._fadeDuration = 0;
        }
        this.renderer.render(this.overlayScene, this.overlayCamera);
    }

    /**
     * Sets the Three.js scene background texture from a URL.
     * Stars are hidden when a background image is active (non-gameplay screens).
     * @param {string} url
     * @param {number} [fadeDurationMs=0] - If > 0, fade in from black over this duration.
     */
    setBackground(url, fadeDurationMs = 0) {
        if (this.threeScene == null) return;
        // Hide stars on non-gameplay screens
        if (this.starPoints) this.starPoints.visible = false;
        if (!url) { this.threeScene.background = null; return; }
        // Keep the black overlay fully opaque while the image loads, then start
        // the fade once the texture is actually ready — avoids fading against nothing.
        // Record the request time so we can subtract the load latency from the duration.
        if (fadeDurationMs > 0 && this._fadeMat != null) {
            this._fadeMat.opacity = 1.0;
            this._fadeDuration = 0; // pause the fade loop until image is loaded
        }
        const requestedAt = Date.now();
        new THREE.TextureLoader().load(
            url,
            (tex) => {
                this.threeScene.background = tex;
                if (fadeDurationMs > 0) {
                    // Subtract time spent waiting for the texture to load so the
                    // total perceived fade duration matches what was requested.
                    const loadLatency = Date.now() - requestedAt;
                    this.startFade(Math.max(0, fadeDurationMs - loadLatency));
                }
            },
            undefined,
            (err) => console.warn('ThreeRenderer: background load failed', url, err)
        );
    }

    /**
     * Clears the scene background and shows the starfield (gameplay mode).
     * @param {number} [fadeDurationMs=0] - If > 0, fade in from black.
     */
    clearBackground(fadeDurationMs = 0) {
        if (this.threeScene != null) this.threeScene.background = null;
        // Show stars during gameplay
        if (this.starPoints) this.starPoints.visible = true;
        if (fadeDurationMs > 0) this.startFade(fadeDurationMs);
    }

    /**
     * Starts a fade-in from black over the given duration in milliseconds.
     * @param {number} durationMs
     */
    startFade(durationMs) {
        if (this._fadeMat == null) return;
        console.log(`[ThreeRenderer] startFade(${durationMs}ms)`);
        this._fadeMat.opacity  = 1.0;
        this._fadeStartTime    = Date.now();
        this._fadeDuration     = durationMs;
    }
}
