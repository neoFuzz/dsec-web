# Three.js Migration Plan — dsec-web

## Table of Contents

1. [What We Found](#1-what-we-found)
2. [What Changes vs. What Stays](#2-what-changes-vs-what-stays)
3. [Phase 1 — Parallel Canvas Setup](#phase-1--parallel-canvas-setup)
4. [Phase 2 — ThreeSceneAdapter](#phase-2--threesceneadapter)
5. [Phase 3 — Model Conversion to BufferGeometry](#phase-3--model-conversion-to-buffergeometry)
6. [Phase 4 — Lighting Translation](#phase-4--lighting-translation)
7. [Phase 5 — Camera Sync](#phase-5--camera-sync)
8. [Phase 6 — Starfield](#phase-6--starfield)
9. [Phase 7 — Special Effects](#phase-7--special-effects)
10. [Effort Estimates](#effort-estimates)
11. [Key Risks and Gotchas](#key-risks-and-gotchas)

---

## 1. What We Found

### The Renderer Architecture

The engine is a **pure software rasterizer** — every triangle in every model is projected and
drawn pixel-by-pixel into a JavaScript `int[][]` array (`ScreenData`), then blitted to a
`<canvas>` via `ctx.putImageData()`. There is zero GPU involvement in the 3D pipeline.

The core rendering loop lives in `Renderer.perspectiveProjection$sd$()` and handles, per frame:

- 15,000 stars drawn as individual pixels
- All triangle polygons manually transformed (custom `Matrix4f` math), near-plane clipped,
  backface culled, shaded, and scanline-rasterised
- A software z-buffer (`float[][]` of squared distances)
- 1x/2x supersampled antialiasing done by blending pixel arrays

The GUI (menus, windows, fonts) is a separate software-rendered layer built on top of the same
pixel buffer in `VirtualScreen`. It must stay as-is.

### Relevant Source Files

| File | Role |
|------|------|
| `js/dsjs/DSMain.js` | Entry point, game loop, event wiring |
| `js/dsjs/DSReference.js` | Singleton registry for all subsystems |
| `js/dsjs/Renderer.js` | Software 3D renderer (perspective projection, shading) |
| `js/dsjs/Scene.js` | Per-frame scene container (camera + PositionedModels) |
| `js/dsjs/PositionedModel.js` | World-space instance of a model (position + rotation + asset) |
| `js/dsjs/Model3DMatrix.js` | XML model parser; root of the asset hierarchy |
| `js/dsjs/ModelFolder.js` | Recursive folder node in model hierarchy |
| `js/dsjs/PolygonGroup.js` | Named collection of triangles with lighting parameters |
| `js/dsjs/PolygonGroupRepresentation.js` | Local 4×4 transform for a polygon group instance |
| `js/dsjs/Polygon.js` | Triangle primitive (3 `Vertex` + `CWColor`) |
| `js/dsjs/Vertex.js` | 3D point with `Matrix4f` transform support |
| `js/dsjs/Matrix4f.js` | 4×4 matrix (full TRS, inverse, rotation helpers) |
| `js/dsjs/LightManager.js` | Transforms and collects `InbuiltLight`s for rendering |
| `js/dsjs/InbuiltLight.js` | Point light with RGB intensity |
| `js/dsjs/DSecFadingLight.js` | Time-based decaying explosion lights |
| `js/dsjs/DSecGame.js` | Main game tick, camera control, scene population |
| `js/dsjs/DSecRound.js` | Round lifecycle, world generation, player placement |
| `js/dsjs/DSecPlayer.js` | Player state, movement physics, weapon system |
| `js/dsjs/ModelLoader.js` | Asset cache (filename → `Model3DMatrix`) |
| `js/CWS/VirtualScreen.js` | Software rasteriser, AA compositing, canvas blit |
| `js/CWS/ScreenData.js` | 2D pixel buffer (`int[][]` of packed RGBA) |
| `assets/models/*.xml` | All 3D model geometry in XML triangle-soup format |

### Coordinate System

- **World space:** XY plane is the arena floor, Z is vertical (elevation). Arena extends ~±600 units in X and Y.
- **Camera space:** Camera looks along +Z. Vertices with z ≤ 0 are clipped.
- **Screen space:** Origin top-left, Y increases downward.
- **Projection:** Simple perspective divide. Focal length = `max(width, height) * 10 / 15`.

### Current Lighting Model

Per-triangle flat shading. For each light:

```
diffuse  = dot(faceNormal, lightDir) ^ dLDS  * dLDS * (4 - reflection*4/100)
specular = dot(reflectedDir, viewDir) ^ rLDS * rLDS * (reflection*4/100)
attenuation = 1000 / distance²
channel += (diffuse + specular) * log(1 + lightIntensity * attenuation)
finalColor = polygonBaseColor * (lightSum + ambient)
```

Log tone-mapping prevents blown-out highlights. Up to 50 lights per frame.

---

## 2. What Changes vs. What Stays

### Keep Untouched

- All game logic: `DSecPlayer`, `DSecGame`, `DSecRound`, `DSecMissileManager`, `DSecBrain`, etc.
- Collision detection: `PositionedModel.intersectsWith()` works in world space, not screen space.
- The `Scene` data model: `cameraX/Y/Z`, `cameraRotation`, `positionedModels`.
- Model loading: `ModelLoader`, `Model3DMatrix`, XML parsing pipeline.
- The data structures: `Polygon`, `Vertex`, `PolygonGroup`, `Matrix4f`.
- All of `VirtualScreen` for the GUI rendering path (windows, fonts, 2D HUD elements).
- `DSMain.loop()` structure and all input handling.

### Replace / Adapt

| Current | Three.js Replacement |
|---------|----------------------|
| `Renderer.perspectiveProjection$sd$()` | `THREE.WebGLRenderer.render(scene, camera)` |
| Software z-buffer (`float[][]`) | WebGL depth buffer (automatic) |
| Scanline rasteriser in `VirtualScreen.renderPolygon()` | Three.js triangle mesh rendering |
| `LightManager.prepareLightsForRendering()` | `THREE.PointLight` objects |
| `Starfield` drawn pixel-by-pixel | `THREE.Points` geometry |
| Camera from `Scene.cameraX/Y/Z` + `cameraRotation` | `THREE.PerspectiveCamera` |
| Lens flare `DSecSpecialEffect` compositing | `THREE.Lensflare` (examples/jsm) or `THREE.Sprite` |
| Shield glow effect | `THREE.Sprite` with additive blending |

---

## Phase 1 — Parallel Canvas Setup

**Effort:** 1–2 days | **Risk:** Low

**Goal:** Get Three.js rendering something to a canvas without breaking any existing code.

### HTML changes (`index.html`)

Add a second canvas behind the existing one. Layer them with CSS:

```html
<div id="game-container" style="position:relative; width:800px; height:600px;">
  <!-- Three.js renders here — sits behind -->
  <canvas id="threeCanvas"
          style="position:absolute; top:0; left:0; z-index:0;"
          width="800" height="600"></canvas>

  <!-- Existing GUI / HUD canvas — sits on top with transparency -->
  <canvas id="3dSpace"
          style="position:absolute; top:0; left:0; z-index:1;"
          width="800" height="600"></canvas>
</div>
```

### GUI canvas transparency

`VirtualScreen.resetVirtualScreen()` currently fills every pixel of the `background` buffer from
`assets/images/background.jpg`. For the Three.js canvas to show through, the `background.jpg`
image must move to Three.js as a scene background (see Phase 3), and `resetVirtualScreen()` must
fill the background buffer with transparent pixels instead:

```javascript
// In VirtualScreen.resetVirtualScreen() — replace the image blit with:
for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
        this.background.point[y][x] = 0x00000000; // fully transparent RGBA
    }
}
```

The canvas `getContext('2d')` call also needs `{ alpha: true }` to allow compositing.

### Three.js bootstrap

Create `js/dsjs/ThreeRenderer.js`:

```javascript
import * as THREE from 'three';

export class ThreeRenderer {
    constructor() {
        const canvas = document.getElementById('threeCanvas');
        this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
        this.renderer.setSize(800, 600);
        this.renderer.setPixelRatio(window.devicePixelRatio);

        this.threeScene = new THREE.Scene();
        this.camera = new THREE.PerspectiveCamera(73.7, 800 / 600, 0.1, 10000);
    }

    render() {
        this.renderer.render(this.threeScene, this.camera);
    }
}
```

Register it on `DSReference` and call `threeRenderer.render()` at the end of `DSMain.loop()`
after `virtualScreen.update()`.

---

### FOV derivation

The existing projection uses this focal length:

```
focalLength = max(width, height) * 10.0 / 15.0
// For 800×600: focalLength = 600 * 0.667 = 400 pixels
FOV_vertical = 2 * atan(height/2 / focalLength) * (180/π)
             = 2 * atan(300 / 400) * 57.3
             ≈ 73.7°
```

Use `new THREE.PerspectiveCamera(73.7, 800/600, 0.1, 10000)`.

---

## Phase 2 — ThreeSceneAdapter

**Effort:** 3–4 days | **Risk:** Medium (matrix axis mapping)

**Goal:** A translation layer that reads `DSReference.scene` each frame and updates the Three.js
scene to match, without touching any game logic.

### Responsibilities

Create `js/dsjs/ThreeSceneAdapter.js`:

1. Maintain a `Map<string, THREE.Object3D>` keyed by `PositionedModel.name()`.
2. Each frame, diff against `scene.positionedModels()` — add new meshes, remove stale ones.
3. Translate `PositionedModel.rotation` (custom `Matrix4f`) → `THREE.Matrix4`.
4. Set `object.position` from `PositionedModel.x/y/z`.
5. Sync the Three.js camera to `scene.cameraX/Y/Z` and `scene.cameraRotation`.
6. Translate all lights from `LightManager` → Three.js `PointLight` pool.

### Per-frame update loop

```javascript
update(dsScene) {
    const activeNames = new Set();

    for (const pm of dsScene.positionedModels()) {
        activeNames.add(pm.name());

        if (!this.meshMap.has(pm.name())) {
            const obj = this.buildObject(pm);
            this.threeScene.add(obj);
            this.meshMap.set(pm.name(), obj);
        }

        const obj = this.meshMap.get(pm.name());
        obj.position.set(pm.x, pm.y, pm.z);
        obj.matrix.copy(matrix4fToThree(pm.rotation));
        obj.matrixAutoUpdate = false;
        // bake position into matrix
        obj.matrix.setPosition(pm.x, pm.y, pm.z);
    }

    // Remove models no longer in the scene
    for (const [name, obj] of this.meshMap) {
        if (!activeNames.has(name)) {
            this.threeScene.remove(obj);
            this.meshMap.delete(name);
        }
    }

    this.syncCamera(dsScene);
    this.syncLights(dsScene);
}
```

### Matrix4f → THREE.Matrix4 conversion

The custom `Matrix4f` stores elements as `element[col][row]` (column-major, Java convention).
`THREE.Matrix4` uses a flat column-major `Float32Array` named `elements` with layout:

```
[m00, m10, m20, m30,  m01, m11, m21, m31,  m02, m12, m22, m32,  m03, m13, m23, m33]
```

Conversion function:

```javascript
function matrix4fToThree(m4f) {
    const e = m4f.element; // e[col][row]
    return new THREE.Matrix4().set(
        e[0][0], e[1][0], e[2][0], e[3][0],
        e[0][1], e[1][1], e[2][1], e[3][1],
        e[0][2], e[1][2], e[2][2], e[3][2],
        e[0][3], e[1][3], e[2][3], e[3][3]
    );
}
```

> **⚠ Verify this mapping against known transforms (e.g. a Z-rotation) before proceeding.**
> The `preMultiply` vs `postMultiply` semantics in the custom code must be confirmed against
> the Three.js convention to ensure rotations are applied in the correct order.

### Coordinate axis alignment

The game arena is in the XY plane with Z pointing up. Three.js defaults to Y-up.
Two options — pick one and apply consistently:

**Option A (recommended):** Configure the Three.js camera's `up` vector and apply a root
scene rotation:

```javascript
this.threeScene.rotation.x = -Math.PI / 2; // rotate world so Z-up maps to Y-up
```

**Option B:** Leave Three.js in default Y-up and swap Y/Z coordinates in every
`obj.position.set(pm.x, pm.z, -pm.y)` call. Less elegant but avoids touching the scene.

---

## Phase 3 — Model Conversion to BufferGeometry

**Effort:** 3–4 days | **Risk:** Low (mechanical mapping)

**Goal:** Convert `Model3DMatrix` assets into Three.js meshes at load time.

### Where to hook in

Add a `toThreeObject(): THREE.Group` method to `Model3DMatrix`, or create a standalone
converter class `js/dsjs/ModelToThreeConverter.js`. Either way the conversion runs once per
unique model, cached by `ModelLoader`.

### PolygonGroup → THREE.Mesh

Each `PolygonGroup` becomes a separate `THREE.Mesh` because groups have distinct material
parameters (reflection, dispersed/reflected light sensitivity).

```javascript
function polygonGroupToMesh(polygonGroup) {
    const positions = [];
    const normals   = [];
    const colors    = [];

    for (const poly of polygonGroup.polygons) {
        // Vertices (flat triangle, no index buffer needed)
        positions.push(poly.v1.x, poly.v1.y, poly.v1.z);
        positions.push(poly.v2.x, poly.v2.y, poly.v2.z);
        positions.push(poly.v3.x, poly.v3.y, poly.v3.z);

        // Flat face normal (same for all 3 verts)
        const ax = poly.v2.x - poly.v1.x, ay = poly.v2.y - poly.v1.y, az = poly.v2.z - poly.v1.z;
        const bx = poly.v3.x - poly.v1.x, by = poly.v3.y - poly.v1.y, bz = poly.v3.z - poly.v1.z;
        const nx = ay*bz - az*by, ny = az*bx - ax*bz, nz = ax*by - ay*bx;
        const len = Math.sqrt(nx*nx + ny*ny + nz*nz) || 1;
        for (let i = 0; i < 3; i++) normals.push(nx/len, ny/len, nz/len);

        // Per-vertex color from polygon base color
        const r = poly.color.red()   / 255;
        const g = poly.color.green() / 255;
        const b = poly.color.blue()  / 255;
        for (let i = 0; i < 3; i++) colors.push(r, g, b);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal',   new THREE.Float32BufferAttribute(normals,   3));
    geo.setAttribute('color',    new THREE.Float32BufferAttribute(colors,    3));

    // Map reflection (0–100 in XML) to shininess (0–128 in Phong)
    const shininess = (polygonGroup.reflection / 100) * 128;

    const mat = new THREE.MeshPhongMaterial({
        vertexColors: true,
        shininess,
        flatShading: true,
        transparent: polygonGroup.polygons.some(p => p.color.alpha() < 255),
    });

    return new THREE.Mesh(geo, mat);
}
```

### TransposedRepresentations → child meshes

Each `transposedRepresentation` is a mirrored/rotated copy of the same polygon group.
They become child `THREE.Mesh` objects inside a `THREE.Group`, each with its own local
matrix from `representation.transformationMatrix`:

```javascript
function polygonGroupToGroup(polygonGroup) {
    const group = new THREE.Group();
    group.add(polygonGroupToMesh(polygonGroup)); // direct representation

    for (const rep of polygonGroup.transposedRepresentations) {
        if (!rep.visible()) continue;
        const child = polygonGroupToMesh(polygonGroup); // same geometry
        child.matrix.copy(matrix4fToThree(rep.transformationMatrix));
        child.matrixAutoUpdate = false;
        group.add(child);
    }
    return group;
}
```

### LOD (detail levels)

`PolygonGroup` names encode detail levels via `name="detail=0"`, `name="detail=1"`, etc.
Groups at the same detail level belong together. Map to `THREE.LOD`:

```javascript
// Distance thresholds — tune to match the existing detailSensitiveRendering logic
const LOD_DISTANCES = [0, 150, 400, 800];

function model3DMatrixToLOD(model3DMatrix) {
    const lod = new THREE.LOD();
    const byDetail = new Map(); // detail level → THREE.Group

    for (const pg of iteratePolygonGroups(model3DMatrix)) {
        const level = Model3DMatrix.getDetailCategoryFromPolygonGroupName(pg.name);
        if (!byDetail.has(level)) byDetail.set(level, new THREE.Group());
        byDetail.get(level).add(polygonGroupToGroup(pg));
    }

    for (const [level, group] of byDetail) {
        lod.addLevel(group, LOD_DISTANCES[level] ?? 800);
    }
    return lod;
}
```

### Background image

Move `assets/images/background.jpg` into Three.js as a scene background texture:

```javascript
const loader = new THREE.TextureLoader();
loader.load('assets/images/background.jpg', (tex) => {
    threeScene.background = tex;
});
```

This removes the need for `VirtualScreen` to fill the background buffer with image data,
enabling the GUI canvas to be transparent (see Phase 1).

---

## Phase 4 — Lighting Translation

**Effort:** 1–2 days | **Risk:** Medium (visual parity not guaranteed)

**Goal:** Replace `LightManager`'s per-triangle light loop with Three.js point lights.

### Ambient light

`scene.lightManager.ambientRed/Green/Blue` is set to `1.5`. In context the values are in a
`0–100` intensity range used by the custom shader, so the effective ambient is quite dim.
Map to:

```javascript
// ambientRed/Green/Blue are in 0–100 range; scale to 0–1 for Three.js
const ambientColor = new THREE.Color(
    ambientRed / 100,
    ambientGreen / 100,
    ambientBlue / 100
);
const ambientLight = new THREE.AmbientLight(ambientColor, 1.0);
threeScene.add(ambientLight);
```

### Point lights (InbuiltLight, tank lights, jewel lights)

The per-frame light list in `LightManager` contains up to 50 lights. Maintain a pool of
`THREE.PointLight` objects and reuse them each frame:

```javascript
class LightPool {
    constructor(threeScene, maxLights = 50) {
        this.lights = Array.from({ length: maxLights }, () => {
            const light = new THREE.PointLight(0xffffff, 0, 2000, 2);
            threeScene.add(light);
            return light;
        });
    }

    sync(lightManager) {
        const n = lightManager.numberOfLightsInRenderingScene;
        for (let i = 0; i < this.lights.length; i++) {
            if (i < n) {
                const r = lightManager.lightRed[i]   / 100;
                const g = lightManager.lightGreen[i] / 100;
                const b = lightManager.lightBlue[i]  / 100;
                this.lights[i].color.setRGB(r, g, b);
                // intensity = max channel, decay handled by distance parameter
                this.lights[i].intensity = Math.max(r, g, b) * 10;
                this.lights[i].position.set(
                    lightManager.lightCameraSpaceX[i],
                    lightManager.lightCameraSpaceY[i],
                    lightManager.lightCameraSpaceZ[i]
                );
                this.lights[i].visible = true;
            } else {
                this.lights[i].visible = false;
            }
        }
    }
}
```

> **Note:** The custom attenuation formula `1000 / d²` with `log(1 + x)` tone mapping won't
> match Three.js physically-based decay exactly. Tune `intensity` and the `distance` /
> `decay` parameters on each `PointLight` to visually match. A custom GLSL shader can
> reproduce the log attenuation exactly if pixel-perfect parity is required.

### DSecFadingLight

`DSecFadingLight` objects are explosion lights with a time-based brightness decay.
They already call `addLightsToScene()` each frame, so they will appear in `LightManager`
automatically once the above sync is in place.

---

## Phase 5 — Camera Sync

**Effort:** 1 day | **Risk:** Medium (matrix convention)

**Goal:** Drive the Three.js camera from `DSReference.scene.cameraX/Y/Z` and
`scene.cameraRotation` each frame.

### Position

```javascript
camera.position.set(scene.cameraX, scene.cameraY, scene.cameraZ);
```

If using the Z-up scene rotation from Phase 2 (Option A), the position also needs swapping:

```javascript
camera.position.set(scene.cameraX, scene.cameraZ, -scene.cameraY);
```

### Rotation

`scene.cameraRotation` is a `Matrix4f` representing the camera's orientation.
Convert and apply:

```javascript
const threeMat = matrix4fToThree(scene.cameraRotation);
camera.setRotationFromMatrix(threeMat);
```

The camera in the software renderer looks along **+Z** in camera space. Three.js cameras
look along **-Z** by default. Depending on how `cameraRotation` was built, you may need to
apply a 180° Y-rotation to the camera after setting its matrix:

```javascript
camera.rotateY(Math.PI); // only if the scene renders flipped
```

Test with a known camera orientation (e.g. overhead mode, `rotationXMatrix(π)`) and verify
the output matches the original renderer before moving on.

---

## Phase 6 — Starfield

**Effort:** 1 day | **Risk:** Low

**Goal:** Replace the 15,000-star per-pixel draw loop with a `THREE.Points` object.

### Current implementation

`Starfield` stores 15,000 stars as `VectorInR3` objects at distance ~1e21 from the origin.
Each frame, `Renderer.drawStarfield()` transforms them by the inverse camera rotation and
draws 4–8 pixels each. This runs entirely on the CPU.

### Three.js replacement

Extract star positions once at init time and hand them to a `THREE.Points` object.
Stars at this scale effectively behave as a skybox — no need to move them; the camera
rotation already makes them appear to shift.

```javascript
function buildStarfield(starfield) {
    const positions = new Float32Array(starfield.numberOfStars * 3);
    const colors    = new Float32Array(starfield.numberOfStars * 3);

    for (let i = 0; i < starfield.numberOfStars; i++) {
        positions[i * 3]     = starfield.star[i].x;
        positions[i * 3 + 1] = starfield.star[i].y;
        positions[i * 3 + 2] = starfield.star[i].z;

        // Brightness based on the existing i%5 distance bucket
        const dist = Math.pow(i % 5, 2.8) / 100;
        colors[i * 3]     = dist + Math.random() * 0.25;
        colors[i * 3 + 1] = dist + Math.random() * 0.25;
        colors[i * 3 + 2] = dist + Math.random() * 0.25;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color',    new THREE.Float32BufferAttribute(colors, 3));

    const mat = new THREE.PointsMaterial({
        vertexColors: true,
        size: 1.5,
        sizeAttenuation: false, // screen-space size, not world-space
    });

    return new THREE.Points(geo, mat);
}
```

Add to the Three.js scene once; no per-frame updates needed for position data.
For the twinkling effect, occasionally update random entries in the color buffer attribute
and set `geo.attributes.color.needsUpdate = true`.

---

## Phase 7 — Special Effects

**Effort:** 1–2 days | **Risk:** Low

**Goal:** Port lens flares and shield glows from CPU pixel compositing to Three.js sprites.

### Current implementation

`DSecSpecialEffect` holds a pre-loaded JPEG graphic and an alpha multiplier. Each frame
the `Renderer` adds effect instances to `CWWindow.dSecSpecialEffects[]`. The window
compositor blits them with alpha blending onto the pixel buffer.

### Shield glow

```javascript
const shieldTex = new THREE.TextureLoader().load('assets/images/shield.jpg');
const shieldMat = new THREE.SpriteMaterial({
    map: shieldTex,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
});
```

One sprite per player, positioned in front of the tank (`player.x + 4*cos(angle)`,
`player.y + 4*sin(angle)`, `0`). Set `sprite.material.opacity` from the existing random
`0.5 + 0.5*Math.random()` factor. Show/hide based on `player.shieldActive()`.

### Lens flares

Use Three.js's built-in lensflare helper:

```javascript
import { Lensflare, LensflareElement } from 'three/examples/jsm/objects/Lensflare.js';

const textureLoader = new THREE.TextureLoader();
const texFlare0 = textureLoader.load('assets/images/mediumLensFlare.jpg');
const texFlare1 = textureLoader.load('assets/images/smallLensFlare.jpg');
const texFlare2 = textureLoader.load('assets/images/tinyLensFlare.jpg');

function createLensflare(light) {
    const lensflare = new Lensflare();
    lensflare.addElement(new LensflareElement(texFlare0, 512, 0));
    lensflare.addElement(new LensflareElement(texFlare1, 256, 0.6));
    lensflare.addElement(new LensflareElement(texFlare2, 60,  0.7));
    light.add(lensflare);
}
```

Attach to the brightest point light each frame, or add to the main overhead light
(`setMainLight` adds a static light at `0, 0, 800`).

---

---

## Effort Estimates

| Phase | Description | Effort | Risk |
|-------|-------------|--------|------|
| 1 | Parallel canvas setup | 1–2 days | Low |
| 2 | ThreeSceneAdapter | 3–4 days | **Medium** |
| 3 | Model conversion (BufferGeometry + LOD) | 3–4 days | Low |
| 4 | Lighting translation | 1–2 days | **Medium** |
| 5 | Camera sync | 1 day | **Medium** |
| 6 | Starfield | 1 day | Low |
| 7 | Special effects | 1–2 days | Low |
| — | Integration testing + visual tuning | 3–5 days | — |

**Total estimate: ~2–3 weeks** for a working Three.js renderer with all game logic untouched.

---

## Key Risks and Gotchas

### 1. Matrix convention mismatch ⚠ Highest priority

The custom `Matrix4f` stores `element[column][row]`. The `preMultiply` and `postMultiply`
operations transform vertices differently from Three.js's conventions. Getting this wrong
produces silently broken rotations — models appear in the right place but with the wrong
orientation, or at wildly wrong positions.

**Mitigation:** Before building `ThreeSceneAdapter`, write a unit test that:
1. Creates a known `Matrix4f` rotation (e.g. `rotationZMatrix(π/4)`).
2. Transforms a known vertex with `vertex.transform(matrix)`.
3. Converts to `THREE.Matrix4` and applies to a `THREE.Vector3`.
4. Asserts both outputs match.

### 2. Camera looking direction

The software renderer's camera looks along **+Z** in camera space. Three.js cameras look
along **-Z**. The `scene.cameraRotation` matrix was built for the +Z convention, so applying
it directly to a Three.js camera will render the scene mirrored or backwards.

**Mitigation:** After syncing camera rotation, test with the known overhead mode
(`cameraRotation = rotationXMatrix(π)`) and verify the arena appears top-down and
unmirrored.

### 3. Coordinate axis (Z-up vs. Y-up)

The game world uses Z as the vertical axis; Three.js defaults to Y-up. Mixing these without
a consistent strategy causes the arena to render on its side or at 90°.

**Mitigation:** Decide on Option A (scene root rotation) or Option B (coordinate swap in
adapter) in Phase 2 and document it. Apply it everywhere in `ThreeSceneAdapter` — never mix
the two approaches.

### 4. GUI overlay transparency

The top canvas currently renders with an opaque background baked from `background.jpg`.
Simply enabling `alpha: true` on the canvas context is not enough — the pixel buffer must
actually write `0x00000000` for "empty" regions. Test this by checking that the menus and
HUD windows appear correctly with the Three.js canvas visible underneath.

### 5. Lighting visual parity

The custom log-attenuation model (`log(1 + intensity * 1000/d²)`) gives a distinct look
that `MeshPhongMaterial` won't reproduce exactly. The game will look different — not
necessarily worse, but different.

If exact visual parity is required for the lighting, write a custom `THREE.ShaderMaterial`
that ports the original GLSL lighting calculation directly. This is optional but adds
roughly 2 extra days of effort.

### 6. Synchronous XML loading

`Model3DMatrix.createModelFromFile()` uses `XMLHttpRequest` in synchronous mode. This
blocks the browser main thread during model loads. It already worked before, and the
Three.js migration doesn't require changing it — but if load times become noticeable after
the migration (Three.js adds its own initialization overhead), switching to async XHR with
a loading screen is the fix.

### 7. `perspectiveViewFlipX/Y` flags

`CWSYSTEM.Environment.perspectiveViewFlipX$()` and `perspectiveViewFlipY$()` can invert
the projection axes at runtime. The Three.js camera has no direct equivalent. If these
flags are ever set to `-1`, the camera's projection matrix needs to be modified:

```javascript
camera.projectionMatrix.elements[0] *= flipX; // column 0, row 0
camera.projectionMatrix.elements[5] *= flipY; // column 1, row 1
camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
```

Check the setup window to see whether these flags are used in practice before deciding
whether to handle this case.

---

## Suggested Implementation Order

```
Phase 1  →  Phase 5  →  Phase 2  →  Phase 3  →  Phase 4  →  Phase 6  →  Phase 7
(canvas)    (camera)    (adapter)   (models)    (lights)    (stars)     (fx)
```

Getting the camera right first (Phase 5) means you can verify the coordinate system and
matrix conventions before investing in the full adapter and model conversion.
