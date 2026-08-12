# Design Document: threejs-renderer

## Overview

The `threejs-renderer` feature replaces the dsec-web software rasterizer with a GPU-accelerated
Three.js (WebGL) renderer. The entire 3D pipeline — perspective projection, z-buffering, flat
shading, starfield, and special effects — is offloaded to the GPU while every piece of game logic,
collision detection, model data, and the CWSYSTEM GUI layer remains completely untouched.

The approach layers two `<canvas>` elements: a back canvas owned by Three.js for 3D content, and
the existing front canvas owned by `VirtualScreen` for GUI/HUD rendered with alpha transparency.
Four new classes bridge the game's existing data model to Three.js: `ThreeRenderer`,
`ThreeSceneAdapter`, `ModelToThreeConverter`, and an inline `LightPool` inside the adapter.

The migration is phased (dual-canvas → camera → adapter → models → lights → starfield → FX) so
each phase is independently testable without breaking the running game.

---

## Architecture

```mermaid
graph TD
    subgraph "Game Logic (unchanged)"
        GL[DSecGame / DSecRound / DSecPlayer]
        CD[PositionedModel.intersectsWith]
        SC[Scene: cameraX/Y/Z, cameraRotation, positionedModels]
        LM[LightManager: prepareLightsForRendering]
    end

    subgraph "CWSYSTEM GUI (unchanged)"
        VS[VirtualScreen — pixel buffer → alpha canvas]
        SD[ScreenData int[][] background filled 0x00000000]
    end

    subgraph "New Three.js Layer"
        TR[ThreeRenderer\nWebGLRenderer + PerspectiveCamera]
        TSA[ThreeSceneAdapter\ndiffs positionedModels each frame]
        MTC[ModelToThreeConverter\nModel3DMatrix → THREE.LOD cached]
        LP[LightPool\npool of 50 THREE.PointLight]
        SF[THREE.Points starfield]
        FX[THREE.Sprite shields\nTHREE.Lensflare flares]
    end

    subgraph "HTML"
        C1["&lt;canvas id=threeCanvas&gt; z-index:0"]
        C2["&lt;canvas id=3dSpace&gt; z-index:1 alpha:true"]
    end

    GL --> SC
    SC --> TSA
    LM --> LP
    TSA --> TR
    MTC --> TSA
    LP --> TR
    SF --> TR
    FX --> TR
    TR --> C1
    VS --> C2
```

---

## Sequence Diagrams

### Per-Frame Render Loop

```mermaid
sequenceDiagram
    participant RAF as requestAnimationFrame
    participant DSM as DSMain.loop()
    participant DSG as DSecGame
    participant VS as VirtualScreen
    participant TSA as ThreeSceneAdapter
    participant TR as ThreeRenderer

    RAF->>DSM: tick
    DSM->>DSG: respondToGameTick()
    Note over DSG: updates Scene.positionedModels,\ncameraX/Y/Z, cameraRotation,\nLightManager lights
    DSM->>VS: update()
    Note over VS: renders GUI/HUD into alpha\npixel buffer, blits to front canvas
    DSM->>TSA: update(DSReference.scene)
    TSA->>TSA: diff positionedModels → add/remove THREE.Object3D
    TSA->>TSA: syncCamera(scene)
    TSA->>TSA: syncLights(scene.lightManager)
    DSM->>TR: render()
    TR->>TR: WebGLRenderer.render(threeScene, camera)
    Note over TR: draws to back canvas (z-index:0)\nGUI canvas composites on top
```

### Model Conversion (load time, once per unique model)

```mermaid
sequenceDiagram
    participant ML as ModelLoader
    participant MTC as ModelToThreeConverter
    participant PG as PolygonGroup
    participant BG as THREE.BufferGeometry
    participant LOD as THREE.LOD

    ML->>MTC: convert(model3DMatrix)
    MTC->>MTC: iterate PolygonGroups via PolygonIterator
    loop each PolygonGroup
        MTC->>PG: read polygons, reflection, dLDS, rLDS
        MTC->>BG: build position/normal/color Float32Arrays
        MTC->>BG: setAttribute position, normal, color
        MTC->>MTC: create MeshPhongMaterial(vertexColors, flatShading)
        MTC->>MTC: group transposedRepresentations as child meshes
        MTC->>LOD: addLevel(group, LOD_DISTANCES[detailCategory])
    end
    MTC-->>ML: THREE.LOD (cached in modelCache Map)
```

---

## Components and Interfaces

### Component 1: ThreeRenderer (`js/dsjs/ThreeRenderer.js`)

**Purpose:** Owns the `THREE.WebGLRenderer`, the `THREE.PerspectiveCamera`, and the root
`THREE.Scene`. Exposed on `DSReference.threeRenderer`. Called once per frame by `DSMain.loop()`.

**Interface:**

```javascript
interface ThreeRenderer {
    threeScene: THREE.Scene
    camera: THREE.PerspectiveCamera
    renderer: THREE.WebGLRenderer

    constructor(): void          // attaches to <canvas id="threeCanvas">
    render(): void               // WebGLRenderer.render(threeScene, camera)
    setBackground(url: string): void  // loads TextureLoader → threeScene.background
}
```

**Responsibilities:**
- Create `THREE.WebGLRenderer` on `#threeCanvas` with `antialias: true`
- Create `THREE.PerspectiveCamera(73.7, 800/600, 0.1, 10000)`
- Expose `threeScene` for `ThreeSceneAdapter` and starfield/FX objects
- Call `renderer.render()` each frame
- Load `background.jpg` as `threeScene.background` texture (replaces the VirtualScreen blit)

---

### Component 2: ThreeSceneAdapter (`js/dsjs/ThreeSceneAdapter.js`)

**Purpose:** Bridges `DSReference.scene` (game data) to the Three.js scene every frame.
Diffs `positionedModels`, syncs camera, syncs lights.

**Interface:**

```javascript
interface ThreeSceneAdapter {
    meshMap: Map<string, THREE.Object3D>   // keyed by PositionedModel.name()
    lightPool: LightPool

    constructor(threeRenderer: ThreeRenderer): void
    update(dsScene: Scene): void
        // 1. diff positionedModels → add/remove objects
        // 2. syncCamera(dsScene)
        // 3. syncLights(dsScene.lightManager)

    buildObject(pm: PositionedModel): THREE.Object3D
        // fetches cached LOD from ModelToThreeConverter
    syncCamera(dsScene: Scene): void
    syncLights(lm: LightManager): void
}
```

**Responsibilities:**
- Maintain `meshMap` as the canonical set of active Three.js objects
- Apply Z-up → Y-up coordinate transform consistently (scene root rotation OR per-object swap)
- Convert `PositionedModel.rotation` (`Matrix4f`) to `THREE.Matrix4` via `matrix4fToThree()`
- Bake world position into `object.matrix` and set `matrixAutoUpdate = false`
- Delegate light sync to `LightPool`

---

### Component 3: ModelToThreeConverter (`js/dsjs/ModelToThreeConverter.js`)

**Purpose:** Converts `Model3DMatrix` asset data to a `THREE.LOD` containing one
`THREE.Group` per detail level. Runs once per unique model at load time; result cached.

**Interface:**

```javascript
interface ModelToThreeConverter {
    modelCache: Map<string, THREE.LOD>   // keyed by model3DMatrix.absoluteFilepath

    convert(model3DMatrix: Model3DMatrix): THREE.LOD
    polygonGroupToMesh(pg: PolygonGroup): THREE.Mesh
    polygonGroupToGroup(pg: PolygonGroup): THREE.Group
        // direct mesh + transposed representation child meshes
}
```

**Responsibilities:**
- Iterate all `PolygonGroup`s via `PolygonIterator.ALL_POLYGON_GROUPS`
- Read `detail` level from `Model3DMatrix.getDetailCategoryFromPolygonGroupName()`
- Build non-indexed `BufferGeometry` with `position`, `normal`, `color` attributes
- Compute flat face normals from cross product of edge vectors
- Map `polygonGroup.reflection` (0–100) → `MeshPhongMaterial.shininess` (0–128)
- Set `transparent: true` on groups containing polygons with `alpha < 255`
- Handle `transposedRepresentations`: each becomes a child `THREE.Mesh` with its local matrix
- Return `THREE.LOD` with levels at distances `[0, 150, 400, 800]`

---

### Component 4: LightPool (inline in `ThreeSceneAdapter`)

**Purpose:** Maintains a fixed pool of `THREE.PointLight` objects to avoid per-frame
allocation. Synced from `LightManager` each frame.

**Interface:**

```javascript
interface LightPool {
    lights: THREE.PointLight[]   // fixed array of maxLights (50)

    constructor(threeScene: THREE.Scene, maxLights: number): void
    sync(lightManager: LightManager): void
        // enable/color/position first N lights, hide the rest
    syncAmbient(lightManager: LightManager): void
}
```

**Responsibilities:**
- Pre-create 50 `THREE.PointLight` objects and add them all to the scene at init
- Each frame: read `lightManager.numberOfLightsInRenderingScene` and set the first N lights
  active with position from `lightCameraSpaceX/Y/Z` and color from `lightRed/Green/Blue / 100`
- Hide excess lights by setting `visible = false`
- Maintain one `THREE.AmbientLight` updated from `lightManager.ambientRed/Green/Blue / 100`
- Use `decay = 2` (inverse-square) and tune `intensity` to approximate original log attenuation

---

## Data Models

### Coordinate System Contract

The game world is Z-up (XY is the arena floor, Z is elevation). Three.js defaults to Y-up.
The chosen strategy is **Option A — scene root rotation**:

```javascript
// Applied once in ThreeRenderer constructor
threeScene.rotation.x = -Math.PI / 2;  // Z-up world → Y-up Three.js
```

All `PositionedModel` positions are passed through without coordinate swapping:
`object.position.set(pm.x, pm.y, pm.z)`. The scene root rotation handles the rest.
This choice must be applied consistently everywhere and never mixed with per-object Y/Z swaps.

---

### Matrix Conversion

`Matrix4f` stores elements as `element[col][row]` (column-major, Java convention).
`THREE.Matrix4.set()` takes arguments in row-major order.

```javascript
/**
 * Convert a game Matrix4f (element[col][row]) to THREE.Matrix4.
 * THREE.Matrix4.set() arguments are row-major: set(m00,m01,...,m33)
 * element[col][row] → row i, col j = element[j][i]
 */
function matrix4fToThree(m4f) {
    const e = m4f.element; // e[col][row]
    // set(row0col0, row0col1, row0col2, row0col3,
    //     row1col0, ...                          )
    return new THREE.Matrix4().set(
        e[0][0], e[1][0], e[2][0], e[3][0],   // row 0
        e[0][1], e[1][1], e[2][1], e[3][1],   // row 1
        e[0][2], e[1][2], e[2][2], e[3][2],   // row 2
        e[0][3], e[1][3], e[2][3], e[3][3]    // row 3
    );
}
```

> **Verification required:** Before wiring into the adapter, confirm this by transforming
> a known vertex with `Matrix4f.rotationZMatrix(Math.PI/4)` and comparing both outputs.

---

### Camera Parameters

The software renderer's focal length determines the FOV for the Three.js camera:

```
focalLength = max(width, height) * 10 / 15
            = 600 * 0.667 = 400 px   (for 800×600)
vFOV        = 2 * atan(height/2 / focalLength) * (180/π)
            = 2 * atan(300/400) * 57.3 ≈ 73.7°
```

```javascript
camera = new THREE.PerspectiveCamera(73.7, 800 / 600, 0.1, 10000);
```

The software renderer's camera looks along **+Z** in camera space; Three.js cameras look
along **-Z**. After applying `cameraRotation`, a 180° Y-rotation corrects this:

```javascript
camera.setRotationFromMatrix(matrix4fToThree(scene.cameraRotation));
camera.rotateY(Math.PI); // correct +Z → -Z looking direction
```

---

### HTML Canvas Layering

```html
<!-- index.html — inside #gameWindow or similar wrapper -->
<div id="game-container" style="position:relative; width:800px; height:600px;">
    <!-- Three.js 3D layer — behind -->
    <canvas id="threeCanvas"
            style="position:absolute; top:0; left:0; z-index:0;"
            width="800" height="600"></canvas>

    <!-- GUI/HUD layer — on top, transparent background -->
    <canvas id="3dSpace"
            style="position:absolute; top:0; left:0; z-index:1;"
            width="800" height="600"></canvas>
</div>
```

`VirtualScreen.resetVirtualScreen()` must fill the background buffer with fully transparent
pixels instead of blitting `background.jpg`:

```javascript
// Replace the image-blit block in resetVirtualScreen() with:
for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
        this.background.point[y][x] = 0x00000000; // transparent RGBA
    }
}
```

The `getContext('2d')` call for `#3dSpace` must include `{ alpha: true }`.

---

## Algorithmic Pseudocode

### ThreeSceneAdapter.update()

```pascal
PROCEDURE ThreeSceneAdapter.update(dsScene)
  INPUT: dsScene — current game Scene
  OUTPUT: Three.js scene updated in place

  SEQUENCE
    activeNames ← new Set

    FOR each pm IN dsScene.positionedModels() DO
      activeNames.add(pm.name())

      IF NOT meshMap.has(pm.name()) THEN
        lod ← ModelToThreeConverter.convert(pm.model3DMatrix)
        threeScene.add(lod)
        meshMap.set(pm.name(), lod)
      END IF

      obj ← meshMap.get(pm.name())
      m   ← matrix4fToThree(pm.rotation)
      m.setPosition(pm.x, pm.y, pm.z)
      obj.matrix.copy(m)
      obj.matrixAutoUpdate ← false
    END FOR

    // Remove stale objects
    FOR each [name, obj] IN meshMap DO
      IF NOT activeNames.has(name) THEN
        threeScene.remove(obj)
        meshMap.delete(name)
      END IF
    END FOR

    syncCamera(dsScene)
    syncLights(dsScene.lightManager)
  END SEQUENCE
END PROCEDURE
```

**Preconditions:**
- `dsScene.positionedModels()` returns a valid array (may be empty)
- `ModelToThreeConverter.convert()` always returns a non-null `THREE.LOD`

**Postconditions:**
- Every model in `dsScene.positionedModels()` has a corresponding entry in `meshMap`
- Every entry in `meshMap` that is absent from `dsScene.positionedModels()` has been removed
- Camera and lights reflect the current frame's state

---

### ModelToThreeConverter.convert()

```pascal
PROCEDURE ModelToThreeConverter.convert(model3DMatrix)
  INPUT:  model3DMatrix — root of asset hierarchy
  OUTPUT: THREE.LOD with one THREE.Group per detail level

  SEQUENCE
    IF modelCache.has(model3DMatrix.absoluteFilepath) THEN
      RETURN modelCache.get(model3DMatrix.absoluteFilepath)
    END IF

    lod       ← new THREE.LOD()
    byDetail  ← new Map   // detail level → THREE.Group

    iter ← new PolygonIterator(model3DMatrix, ALL_POLYGON_GROUPS)

    WHILE true DO
      pg ← iter.nextPolygonGroup()
      IF pg = null THEN BREAK END IF

      level ← Model3DMatrix.getDetailCategoryFromPolygonGroupName(pg.name)
      IF NOT byDetail.has(level) THEN
        byDetail.set(level, new THREE.Group())
      END IF
      byDetail.get(level).add(polygonGroupToGroup(pg))
    END WHILE

    LOD_DISTANCES ← [0, 150, 400, 800]
    FOR each [level, group] IN byDetail DO
      lod.addLevel(group, LOD_DISTANCES[level] ?? 800)
    END FOR

    modelCache.set(model3DMatrix.absoluteFilepath, lod)
    RETURN lod
  END SEQUENCE
END PROCEDURE
```

**Preconditions:**
- `model3DMatrix` has a valid `rootFolder` with at least one `PolygonGroup`
- `model3DMatrix.absoluteFilepath` is a stable, unique cache key

**Postconditions:**
- Result is cached; subsequent calls for the same model return the same `THREE.LOD` instance
- Each LOD level group contains geometry for all `PolygonGroup`s at that detail level

---

### polygonGroupToMesh()

```pascal
PROCEDURE polygonGroupToMesh(polygonGroup)
  INPUT:  polygonGroup — collection of triangles with material params
  OUTPUT: THREE.Mesh with BufferGeometry + MeshPhongMaterial

  SEQUENCE
    positions ← []
    normals   ← []
    colors    ← []

    FOR each poly IN polygonGroup.polygons DO
      // Positions (flat, non-indexed)
      APPEND poly.v1.x, poly.v1.y, poly.v1.z TO positions
      APPEND poly.v2.x, poly.v2.y, poly.v2.z TO positions
      APPEND poly.v3.x, poly.v3.y, poly.v3.z TO positions

      // Flat face normal via cross product
      ax ← poly.v2.x - poly.v1.x
      ay ← poly.v2.y - poly.v1.y
      az ← poly.v2.z - poly.v1.z
      bx ← poly.v3.x - poly.v1.x
      by ← poly.v3.y - poly.v1.y
      bz ← poly.v3.z - poly.v1.z
      nx ← ay*bz - az*by
      ny ← az*bx - ax*bz
      nz ← ax*by - ay*bx
      len ← sqrt(nx*nx + ny*ny + nz*nz)
      IF len = 0 THEN len ← 1 END IF
      FOR i ← 1 TO 3 DO
        APPEND nx/len, ny/len, nz/len TO normals
      END FOR

      // Per-vertex color (same for all 3 verts, from polygon base color)
      r ← poly.color.red()   / 255
      g ← poly.color.green() / 255
      b ← poly.color.blue()  / 255
      FOR i ← 1 TO 3 DO
        APPEND r, g, b TO colors
      END FOR
    END FOR

    geo ← new THREE.BufferGeometry()
    geo.setAttribute('position', Float32BufferAttribute(positions, 3))
    geo.setAttribute('normal',   Float32BufferAttribute(normals,   3))
    geo.setAttribute('color',    Float32BufferAttribute(colors,    3))

    shininess ← (polygonGroup.reflection / 100) * 128
    hasAlpha  ← ANY poly IN polygonGroup.polygons WHERE poly.color.alpha() < 255

    mat ← new THREE.MeshPhongMaterial({
      vertexColors: true,
      flatShading:  true,
      shininess:    shininess,
      transparent:  hasAlpha
    })

    RETURN new THREE.Mesh(geo, mat)
  END SEQUENCE
END PROCEDURE
```

**Loop Invariant:**
- After processing polygon i: `positions`, `normals`, and `colors` each contain exactly `(i+1)*9`,
  `(i+1)*9`, and `(i+1)*9` entries respectively, maintaining 3 vertices × 3 components per polygon.

---

## Key Functions with Formal Specifications

### matrix4fToThree(m4f)

```javascript
function matrix4fToThree(m4f: Matrix4f): THREE.Matrix4
```

**Preconditions:**
- `m4f` is non-null and `m4f.element` is a 4×4 two-dimensional array
- `m4f.element[col][row]` convention (column-major, Java-origin)

**Postconditions:**
- Returns a `THREE.Matrix4` representing the same linear transform
- `result.elements` is a column-major `Float32Array` matching Three.js convention
- For pure rotation matrices: `result.determinant() ≈ 1.0 ± 1e-5`
- No mutation of `m4f`

---

### ThreeSceneAdapter.syncCamera(dsScene)

```javascript
function syncCamera(dsScene: Scene): void
```

**Preconditions:**
- `dsScene.cameraRotation` is a valid `Matrix4f` rotation
- `dsScene.cameraX/Y/Z` are finite numbers

**Postconditions:**
- `camera.position` equals `(dsScene.cameraX, dsScene.cameraY, dsScene.cameraZ)`
- `camera` orientation is derived from `dsScene.cameraRotation` with the +Z→−Z correction applied
- Camera `up` vector remains consistent with chosen coordinate convention

---

### LightPool.sync(lightManager)

```javascript
function sync(lightManager: LightManager): void
```

**Preconditions:**
- `lightManager.numberOfLightsInRenderingScene` is in `[0, 50]`
- `lightCameraSpaceX/Y/Z`, `lightRed/Green/Blue` arrays have length ≥ `numberOfLightsInRenderingScene`

**Postconditions:**
- The first `n = numberOfLightsInRenderingScene` lights in the pool have `visible = true`
- Lights `[n, maxLights)` have `visible = false`
- Each active light's `color` equals `RGB(lightRed[i]/100, lightGreen[i]/100, lightBlue[i]/100)`
- Each active light's `position` equals `(lightCameraSpaceX[i], lightCameraSpaceY[i], lightCameraSpaceZ[i])`

---

### buildStarfield(starfield)

```javascript
function buildStarfield(starfield: Starfield): THREE.Points
```

**Preconditions:**
- `starfield.star` array has length ≥ `starfield.numberOfStars`
- All `star[i]` are non-null `VectorInR3` instances

**Postconditions:**
- Returns a `THREE.Points` containing `numberOfStars` points
- Point positions match `star[i].x/y/z` values exactly
- `sizeAttenuation = false` (screen-space constant size)
- Object is static — no per-frame position updates needed

---

## Example Usage

### Bootstrapping in DSReference constructor

```javascript
// In DSReference constructor, after existing initializations:
DSReference.threeRenderer = new ThreeRenderer();
DSReference.threeSceneAdapter = new ThreeSceneAdapter(DSReference.threeRenderer);

// Build starfield once
const starfield = DSReference.renderer.starfield; // existing Starfield object
const stars = buildStarfield(starfield);
DSReference.threeRenderer.threeScene.add(stars);

// Load background
DSReference.threeRenderer.setBackground('assets/images/background.jpg');
```

### Per-frame call in DSMain.loop()

```javascript
loop() {
    // ... existing game tick calls unchanged ...
    dsector.DSReference.dsecGame.respondToGameTick();
    dsector.DSReference.gui.drawWindows();
    dsector.TimedInstruction.executeInstructionsDue();
    CWSYSTEM.Environment.processButtonsAndKeysThatAreHeld();
    dsector.DSReference.virtualScreen.update();   // GUI → alpha front canvas

    // NEW: Three.js 3D rendering
    dsector.DSReference.threeSceneAdapter.update(dsector.DSReference.scene);
    dsector.DSReference.threeRenderer.render();   // → back canvas (behind GUI)

    if (!CWSYSTEM.Global.runState) {
        DSMain.endApplication();
    } else {
        requestAnimationFrame(dsector.dsMain.loop);
    }
}
```

### Shield sprite setup

```javascript
// One-time setup per player slot
const shieldTex = new THREE.TextureLoader().load('assets/images/shield.png');
const shieldMat = new THREE.SpriteMaterial({
    map: shieldTex,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
});
const shieldSprite = new THREE.Sprite(shieldMat);
threeScene.add(shieldSprite);

// Per-frame update
shieldSprite.visible = player.shieldActive();
if (shieldSprite.visible) {
    shieldSprite.material.opacity = 0.5 + 0.5 * Math.random();
    shieldSprite.position.set(player.x, player.y, player.z);
}
```

### Lens flare attachment

```javascript
import { Lensflare, LensflareElement } from 'three/examples/jsm/objects/Lensflare.js';

const texFlare0 = loader.load('assets/images/mediumLensFlare.jpg');
const texFlare1 = loader.load('assets/images/smallLensFlare.jpg');
const texFlare2 = loader.load('assets/images/tinyLensFlare.jpg');

// Attach to the brightest/main point light once
const flare = new Lensflare();
flare.addElement(new LensflareElement(texFlare0, 512, 0.0));
flare.addElement(new LensflareElement(texFlare1, 256, 0.6));
flare.addElement(new LensflareElement(texFlare2,  60, 0.7));
mainLight.add(flare);
```

---

## Correctness Properties

### Property 1: Mesh Map Consistency

At the end of every call to `ThreeSceneAdapter.update()`, the set of keys in `meshMap`
equals exactly the set of names returned by `dsScene.positionedModels().map(pm => pm.name())`.
No stale entries accumulate between frames.

**Validates: Requirements 3.3**

### Property 2: Model Conversion Idempotency

For any `Model3DMatrix` instance, calling `ModelToThreeConverter.convert()` twice with the same
object returns the identical `THREE.LOD` instance (reference equality). No duplicate geometry
is created on repeated calls.

**Validates: Requirements 5.2**

### Property 3: Matrix Round-Trip Accuracy

For any pure rotation `Matrix4f` R, `matrix4fToThree(R).determinant()` is within `1e-5` of
`1.0`, confirming no scaling or shearing is introduced by the conversion function.

**Validates: Requirements 4.2**

### Property 4: Light Pool Bounds

`LightPool.sync()` never enables more lights than `maxLights` (50). After sync, exactly
`min(numberOfLightsInRenderingScene, maxLights)` lights have `visible = true`; the rest
have `visible = false`.

**Validates: Requirements 7.2, 7.3**

### Property 5: GUI Transparency

After `VirtualScreen.resetVirtualScreen()` completes, every pixel in `background.point[y][x]`
equals `0x00000000`. The alpha channel of the `#3dSpace` canvas context is `true`, so the
Three.js back canvas shows through any undrawn GUI region.

**Validates: Requirements 1.3**

### Property 6: Coordinate System Non-Mixing

No call to `object.position.set()` swaps Y and Z coordinates anywhere in `ThreeSceneAdapter`.
The single scene root rotation (`threeScene.rotation.x = -Math.PI/2`) is the sole coordinate
transform applied — it is never combined with per-object Y/Z swaps.

**Validates: Requirements 3.5**

### Property 7: LOD Level Coverage

For every `PolygonGroup` in a `Model3DMatrix`, the group's detail level (parsed from its name
via `getDetailCategoryFromPolygonGroupName`) maps to exactly one LOD level in the returned
`THREE.LOD`. Groups with unrecognized detail levels default to distance `800`.

**Validates: Requirements 5.8**

### Property 8: Collision Detection Independence

`PositionedModel.intersectsWith()` operates entirely in game world space using `Matrix4f` and
vertex data. It has no dependency on the Three.js scene graph and produces identical results
before and after the renderer migration.

**Validates: Requirements 10.1**

---

## Error Handling

### Matrix inversion failure

`Matrix4f.inverse()` returns `undefined` if the matrix is not invertible (determinant = 0).
`ThreeSceneAdapter.syncCamera()` must guard against this:

```javascript
const inv = scene.cameraRotation.inverse();
if (inv == null) {
    // Skip camera update this frame; camera stays at last valid orientation
    return;
}
```

### Model conversion with no polygons

If a `PolygonGroup` has zero polygons, `polygonGroupToMesh()` returns a `THREE.Mesh` with
an empty `BufferGeometry`. This is valid in Three.js and renders nothing — no crash.

### Missing canvas element

`ThreeRenderer` constructor checks for `#threeCanvas` and throws a descriptive error if
absent, matching the existing pattern in `DSReference.alertManager.messageQueued()`.

### Texture load failure

`THREE.TextureLoader.load()` accepts an `onError` callback. Failed texture loads (network
error, missing asset) log a console warning and leave `threeScene.background` as the default
color, avoiding a blank or crashed frame.

### perspectiveViewFlipX/Y flags

`CWSYSTEM.Environment.perspectiveViewFlipX$()` and `perspectiveViewFlipY$()` return `±1`.
If either is `-1`, the camera projection matrix must be adjusted:

```javascript
const flipX = CWSYSTEM.Environment.perspectiveViewFlipX$();
const flipY = CWSYSTEM.Environment.perspectiveViewFlipY$();
if (flipX !== 1 || flipY !== 1) {
    camera.updateProjectionMatrix();
    camera.projectionMatrix.elements[0] *= flipX;  // m00
    camera.projectionMatrix.elements[5] *= flipY;  // m11
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
}
```

---

## Testing Strategy

### Unit Testing Approach

Key unit tests to write before integration:

- `matrix4fToThree`: Apply known rotations (rotZ(π/4), rotX(π)) and verify vertex transform output
  matches `Matrix4f.preMultiply` output to within floating-point precision
- `polygonGroupToMesh`: Given a single-polygon group, verify `positions` array length = 9,
  `normals` array length = 9, and normal is unit-length
- `LightPool.sync`: Verify exactly `n` lights are visible after syncing with `n` active lights,
  and `maxLights - n` are hidden
- `ModelToThreeConverter.convert` caching: Verify the second call with the same model returns
  the same `THREE.LOD` reference without rebuilding geometry

### Property-Based Testing Approach

**Property test library:** fast-check

Key properties:

- For any valid `Matrix4f` (composed of translations and rotations), `matrix4fToThree()` output
  has determinant `1.0 ± 1e-4`
- For any list of `n` lights where `0 ≤ n ≤ 50`, after `LightPool.sync()`, exactly
  `min(n, 50)` lights are visible
- For any `PolygonGroup` with `k` polygons, the resulting `BufferGeometry` has
  `positions.count === k * 3`
- The mesh map key set equals the positioned models name set after any sequence of adds/removes

### Integration Testing Approach

- **Phase 1 smoke test:** Both canvases are in the DOM. GUI renders opaque on top. `#threeCanvas`
  shows a solid background color (Three.js is running).
- **Camera orientation test:** Put the game in overhead camera mode
  (`rotationXMatrix(Math.PI)`) and verify the arena renders top-down without mirroring.
- **Matrix convention test:** Place a known model (e.g., `redDot.xml`) at position `(100, 0, 0)`.
  Confirm it appears 100 units to the right of center, not in an unexpected direction.
- **LOD distance test:** Verify that models far from the camera switch to lower-detail levels
  (fewer vertices) by counting `BufferGeometry` position entries at different distances.
- **Light sync test:** Enable one `InbuiltLight` at a known position and verify a `THREE.PointLight`
  appears in the scene at the corresponding camera-space position.

---

## Performance Considerations

- **No per-frame geometry rebuilding.** `BufferGeometry` is built once at load time and
  cached. Only `object.matrix` is updated each frame — no attribute uploads.
- **Mesh map diffing.** The `ThreeSceneAdapter` diff loop is O(n) in the number of positioned
  models. The typical frame has ~10–50 models, making this negligible.
- **Light pool pre-allocation.** All 50 `THREE.PointLight` objects are created at startup
  and reused each frame. This avoids GC pressure from per-frame light creation.
- **Starfield is static.** 15,000 stars are uploaded to GPU once and never updated unless
  the twinkling effect is enabled (which requires a single `needsUpdate = true` on the
  color attribute for a small random subset, not a full re-upload).
- **LOD reduces GPU load.** Models far from the camera use lower-polygon representations,
  matching the existing `detailSensitiveRendering` behavior in `Renderer`.
- **Supersampling removed.** The software renderer's 2× temporal supersampling is eliminated.
  GPU MSAA via `antialias: true` on `WebGLRenderer` provides equivalent quality at no
  CPU cost.
- **Three.js `antialias: true`** triggers MSAA on most WebGL implementations without
  needing a custom render target, keeping the renderer setup simple.

---

## Security Considerations

- **No new network requests.** All assets (`background.jpg`, `shield.png`, lens flare JPEGs)
  are already bundled in `assets/images/` and loaded via `THREE.TextureLoader` with the
  same relative URLs as the existing `CWGraphics` loader.
- **No eval or dynamic code.** Three.js GLSL shaders are compiled from static string
  literals inside the Three.js library, not constructed from user data.
- **Canvas cross-origin.** Both canvases are same-origin. No CORS issues arise from adding
  a second canvas to the same HTML document.
- **Content Security Policy.** If the deployment adds a CSP header, `'unsafe-eval'` is not
  required for WebGL. A `script-src 'self'` policy is sufficient for Three.js ESM imports.

---

## Dependencies

| Dependency | Version | Purpose |
|---|---|---|
| `three` | ^0.165.0 | WebGLRenderer, PerspectiveCamera, BufferGeometry, LOD, PointLight, Points, Sprite |
| `three/examples/jsm/objects/Lensflare.js` | (bundled with three) | Lens flare post-effect |

Three.js should be imported as an ES module via a package manager (npm/yarn) and bundled,
or loaded from a CDN import map. The existing project uses native ES modules
(`import { dsector } from './dsector.js'`), so Three.js fits the same pattern.

No other new runtime dependencies are introduced. The migration removes the dependency on
`Renderer.perspectiveProjection$sd$()` and `VirtualScreen.renderPolygon()` for 3D content,
but those methods remain in place for any non-3D use and for a clean rollback path.
