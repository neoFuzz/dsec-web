# Implementation Plan: threejs-renderer

## Overview

Replace the dsec-web software rasterizer with a Three.js (WebGL) renderer. Two `<canvas>`
elements are layered so Three.js draws 3D content behind the existing alpha-transparent GUI
canvas. Four new JavaScript classes (`ThreeRenderer`, `ThreeSceneAdapter`,
`ModelToThreeConverter`, `LightPool`) bridge the game's existing data model to Three.js.
Implementation follows the phased order: dual-canvas HTML → matrix util → ThreeRenderer →
ThreeSceneAdapter → ModelToThreeConverter → LightPool → starfield → shield/lensflare FX →
DSReference + DSMain.loop wiring → disable software renderer 3D path.

---

## Tasks

- [x] 1. Dual-canvas HTML structure and VirtualScreen alpha transparency
  - [x] 1.1 Add `<canvas id="threeCanvas">` behind `<canvas id="3dSpace">` in `index.html`
    - Insert a wrapping `<div id="game-container">` with `position:relative; width:800px; height:600px`
      inside `#center-content` / `#gameWindow` area of `index.html`
    - Add `<canvas id="threeCanvas" style="position:absolute; top:0; left:0; z-index:0;" width="800" height="600">`
      as the first child of the wrapper
    - Set `<canvas id="3dSpace">` to `style="position:absolute; top:0; left:0; z-index:1;"` — note: `#3dSpace` is
      currently created dynamically by `VirtualScreen`; add it to HTML statically so the stacking order is enforced
    - _Requirements: 1.1, 1.2_

  - [x] 1.2 Make `VirtualScreen` use `{ alpha: true }` context and fill background with transparent pixels
    - In `VirtualScreen.constructor()`, change the `getContext('2d')` call that creates `this.bi` to use
      `{ alpha: true }` option
    - In `VirtualScreen.resetVirtualScreen()`, replace the `background.jpg` image-blit block with a double loop
      setting `this.background.point[y][x] = 0x00000000` for all pixels (transparent RGBA)
    - Keep the existing `canvas.getContext('2d', {willReadFrequently: true, willWriteFrequently: true})` call
      in `resetVirtualScreen` unchanged — only the pixel-fill logic changes
    - _Requirements: 1.2, 1.3, 1.5_

  - [ ] 1.3 Write property test for GUI transparency (Property 5)
    - **Property 5: GUI Transparency**
    - After `VirtualScreen.resetVirtualScreen()` runs, every value in `background.point[y][x]` must equal `0x00000000`
    - Use fast-check to generate arbitrary `(width, height)` pairs and assert the invariant holds
    - **Validates: Requirements 1.3**

- [x] 2. `matrix4fToThree` utility function
  - [x] 2.1 Create `js/dsjs/matrix4fToThree.js` with the conversion function
    - Export a named function `matrix4fToThree(m4f)` that reads `m4f.element[col][row]` (column-major)
      and calls `new THREE.Matrix4().set(...)` with arguments in row-major order as specified in the design
    - Guard against null/undefined input — throw a descriptive error if `m4f` or `m4f.element` is absent
    - Do not mutate the input `m4f`
    - _Requirements: 4.1, 4.4_

  - [ ]* 2.2 Write unit tests for `matrix4fToThree`
    - Instantiate `Matrix4f.rotationZMatrix(Math.PI / 4)`, call `matrix4fToThree`, transform a known vertex
      `(1, 0, 0)` using the resulting `THREE.Matrix4`, and assert the output matches
      `vertex.transform(rotationZMatrix)` to within `1e-5`
    - Also test the identity matrix: result must have all diagonal elements `1.0` and off-diagonal `0.0`
    - _Requirements: 4.3_

  - [ ]* 2.3 Write property test for matrix round-trip accuracy (Property 3)
    - **Property 3: Matrix Round-Trip Accuracy**
    - Use fast-check to generate arbitrary rotation angles and compose `Matrix4f` rotation matrices
    - Assert that `matrix4fToThree(R).determinant()` is within `1e-5` of `1.0` for any pure rotation
    - Assert that the input `Matrix4f` is not mutated after the call
    - **Validates: Requirements 4.2, 4.4**

- [x] 3. `ThreeRenderer` class
  - [x] 3.1 Create `js/dsjs/ThreeRenderer.js` with `THREE.WebGLRenderer` and `THREE.PerspectiveCamera`
    - Import `THREE` from the `three` npm package
    - Constructor: find `<canvas id="threeCanvas">` in the DOM; if absent, call
      `dsector.DSReference.alertManager.messageQueued(...)` with a descriptive error and return
    - Create `this.renderer = new THREE.WebGLRenderer({ canvas: canvasEl, antialias: true })`
    - Create `this.threeScene = new THREE.Scene()`
    - Set `this.threeScene.rotation.x = -Math.PI / 2` for Z-up → Y-up coordinate mapping
    - Create `this.camera = new THREE.PerspectiveCamera(73.7, 800 / 600, 0.1, 10000)`
    - Implement `render()`: call `this.renderer.render(this.threeScene, this.camera)`
    - Implement `setBackground(url)`: use `new THREE.TextureLoader().load(url, tex => { this.threeScene.background = tex; },
      undefined, err => console.warn('ThreeRenderer: background texture failed', err))`
    - Export the class as a named export within the `dsector` namespace (matching existing file patterns)
    - _Requirements: 2.1, 2.2, 2.3, 2.5, 2.6_

- [x] 4. `ThreeSceneAdapter` class
  - [x] 4.1 Create `js/dsjs/ThreeSceneAdapter.js` skeleton with `meshMap` and `LightPool` inline class
    - Define `ThreeSceneAdapter` with constructor taking `threeRenderer`; store `this.threeRenderer`,
      `this.threeScene = threeRenderer.threeScene`, and `this.camera = threeRenderer.camera`
    - Initialize `this.meshMap = new Map()`
    - Define `LightPool` as an inner class (or in the same file) with constructor `(threeScene, maxLights = 50)`:
      pre-create 50 `THREE.PointLight` objects, add them all to `threeScene`, all `visible = false`
      Add one `THREE.AmbientLight` to `threeScene`
    - Instantiate `this.lightPool = new LightPool(this.threeScene)`
    - _Requirements: 3.1, 7.1_

  - [x] 4.2 Implement `ThreeSceneAdapter.update(dsScene)` — model diffing and matrix application
    - Implement the diff loop from the pseudocode: build `activeNames` Set, add new `PositionedModel`
      entries to `meshMap` via `ModelToThreeConverter.convert(pm.model3DMatrix)`, call `threeScene.add(lod)`;
      then remove stale entries from `meshMap` and `threeScene.remove(obj)`
    - Apply per-object transform: `matrix4fToThree(pm.rotation)` then `m.setPosition(pm.x, pm.y, pm.z)`,
      copy to `obj.matrix`, set `obj.matrixAutoUpdate = false`
    - Do NOT swap Y/Z on `pm.x/y/z` — the scene root rotation handles coordinate mapping
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6_

  - [ ]* 4.3 Write property test for mesh map consistency (Property 1)
    - **Property 1: Mesh Map Consistency**
    - Use fast-check to generate arbitrary arrays of `PositionedModel`-like objects across sequential frames
    - After each `update()`, assert `meshMap.keys()` equals exactly the set of `pm.name()` values
    - Assert no stale entries accumulate across multiple update calls with changing model sets
    - **Validates: Requirements 3.3**

  - [x] 4.4 Implement `ThreeSceneAdapter.syncCamera(dsScene)`
    - Set `this.camera.position.set(dsScene.cameraX, dsScene.cameraY, dsScene.cameraZ)`
    - Call `scene.cameraRotation.inverse()`; if result is null/undefined, skip camera update and return
    - Apply `matrix4fToThree(dsScene.cameraRotation)` and call `camera.setRotationFromMatrix(m)`
      then `camera.rotateY(Math.PI)` to correct +Z → −Z looking direction
    - Handle `perspectiveViewFlipX$()` / `perspectiveViewFlipY$()` flags: after `camera.updateProjectionMatrix()`,
      multiply `camera.projectionMatrix.elements[0]` by flipX and `elements[5]` by flipY if either is `-1`
    - _Requirements: 6.1, 6.2, 6.3, 6.4_

  - [x] 4.5 Implement `LightPool.sync(lightManager)` and `LightPool.syncAmbient(lightManager)`
    - In `sync`: read `n = lightManager.numberOfLightsInRenderingScene`; for indices `0..n-1` set
      `light.visible = true`, `light.position.set(lightCameraSpaceX[i], lightCameraSpaceY[i], lightCameraSpaceZ[i])`,
      `light.color.setRGB(lightRed[i]/100, lightGreen[i]/100, lightBlue[i]/100)`; for indices `n..49` set
      `light.visible = false`
    - In `syncAmbient`: set `ambientLight.color.setRGB(lm.ambientRed/100, lm.ambientGreen/100, lm.ambientBlue/100)`
    - Call `lightPool.sync(dsScene.lightManager)` and `lightPool.syncAmbient(dsScene.lightManager)` from `update()`
    - _Requirements: 7.2, 7.3, 7.4, 7.5, 7.6_

  - [ ]* 4.6 Write property test for LightPool bounds (Property 4)
    - **Property 4: Light Pool Bounds**
    - Use fast-check to generate `n` in `[0, 60]` and a matching `lightManager` stub
    - After `LightPool.sync()`, assert exactly `min(n, 50)` lights have `visible = true`
      and the remaining `50 - min(n, 50)` have `visible = false`
    - **Validates: Requirements 7.2, 7.3**

- [x] 5. Checkpoint — core adapter and matrix pipeline
  - Ensure `matrix4fToThree` unit tests pass, `ThreeRenderer` and `ThreeSceneAdapter` instantiate without errors.
    Ask the user if questions arise.

- [x] 6. `ModelToThreeConverter` class
  - [x] 6.1 Create `js/dsjs/ModelToThreeConverter.js` with `modelCache` and `convert(model3DMatrix)`
    - Initialize `this.modelCache = new Map()` keyed by `model3DMatrix.absoluteFilepath`
    - In `convert()`: return cached `THREE.LOD` if present; otherwise create it, populate, cache, and return
    - Iterate `PolygonGroup`s via `new dsector.PolygonIterator(model3DMatrix, dsector.PolygonIterator.ALL_POLYGON_GROUPS)`
    - Group by detail level using `Model3DMatrix.getDetailCategoryFromPolygonGroupName(pg.name)`
    - For each detail level group, call `lod.addLevel(group, LOD_DISTANCES[level] ?? 800)` where
      `LOD_DISTANCES = [0, 150, 400, 800, 800, 800]`
    - _Requirements: 5.1, 5.2, 5.8_

  - [x] 6.2 Implement `polygonGroupToGroup(pg)` with `BufferGeometry` construction
    - Build `positions`, `normals`, and `colors` `Float32Array`s per the `polygonGroupToMesh` pseudocode:
      3 vertices × 3 components per polygon; flat face normal via cross product of edge vectors, normalized
      (guard against zero-length normals by using `len || 1`)
    - Set `geo.setAttribute('position', ...)`, `geo.setAttribute('normal', ...)`, `geo.setAttribute('color', ...)`
    - Create `MeshPhongMaterial({ vertexColors: true, flatShading: true, shininess: (pg.reflection/100)*128,
      transparent: hasAlpha })` where `hasAlpha` is true if any polygon's `alpha < 255`
    - For models with `transposedRepresentations`: create a parent `THREE.Group`; add the base mesh plus one
      child `THREE.Mesh` per representation, each with its local `THREE.Matrix4` from `representation.transformationMatrix`
      converted via `matrix4fToThree`
    - Return the `THREE.Group`
    - _Requirements: 5.3, 5.4, 5.5, 5.6, 5.7_

  - [x] 6.3 Write unit tests for `ModelToThreeConverter`
    - Given a stub `PolygonGroup` with 1 polygon, assert `positions.count === 3`, `normals.count === 3`,
      and the normal vector has length `1.0 ± 1e-5`
    - Given a stub `PolygonGroup` with `reflection = 50`, assert `material.shininess === 64`
    - Given a polygon with `alpha < 255`, assert `material.transparent === true`
    - _Requirements: 5.3, 5.4, 5.5, 5.6_

  - [x] 6.4 Write property test for model conversion idempotency (Property 2)
    - **Property 2: Model Conversion Idempotency**
    - Use fast-check to generate a variety of stub `model3DMatrix` objects with stable `absoluteFilepath` keys
    - Assert that calling `convert()` twice with the same object returns the exact same `THREE.LOD` reference
      (`===` equality)
    - **Validates: Requirements 5.2**

  - [x] 6.5 Write property test for LOD level coverage (Property 7)
    - **Property 7: LOD Level Coverage**
    - Use fast-check to generate `model3DMatrix` stubs with polygon groups at various detail levels (0–5)
      and unrecognized levels
    - Assert that every polygon group maps to exactly one LOD level entry in the returned `THREE.LOD`
    - Assert that unrecognized detail levels default to distance `800`
    - **Validates: Requirements 5.8**

- [x] 7. `buildStarfield` function (THREE.Points)
  - [x] 7.1 Create `buildStarfield(starfield)` function in `js/dsjs/ThreeRenderer.js` or a separate helper file
    - Build a `Float32Array` of size `starfield.numberOfStars * 3` from `starfield.star[i].x/y/z`
    - Create `THREE.BufferGeometry`, set `'position'` attribute with stride 3
    - Create `THREE.PointsMaterial({ color: 0xffffff, size: 1.0, sizeAttenuation: false })`
    - Return `new THREE.Points(geometry, material)`
    - The returned object is static — no per-frame updates are needed
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5_

- [x] 8. Shield and lens flare special effects
  - [x] 8.1 Implement shield `THREE.Sprite` management in `ThreeSceneAdapter`
    - Add a `shieldSprites: Map<number, THREE.Sprite>` keyed by player index
    - On first call for each player slot, create a `THREE.Sprite` with `THREE.SpriteMaterial`
      using `assets/images/shield.png`, `THREE.AdditiveBlending`, `transparent: true`, `depthWrite: false`;
      wrap `TextureLoader.load` in an error callback that logs a console warning and skips the sprite
    - Add the sprite to `threeScene`
    - Per-frame (in `update()`): for each active player, set `sprite.visible = player.shieldActive()`;
      if visible, set `sprite.material.opacity = 0.5 + 0.5 * Math.random()` and
      `sprite.position.set(player.x, player.y, player.z)`
    - _Requirements: 9.1, 9.2, 9.3, 9.5_

  - [x] 8.2 Implement `THREE.Lensflare` attachment on the primary point light
    - Import `Lensflare` and `LensflareElement` from `three/examples/jsm/objects/Lensflare.js`
    - Load `mediumLensFlare.jpg`, `smallLensFlare.jpg`, `tinyLensFlare.jpg` via `TextureLoader`;
      wrap each in an error callback logging a console warning
    - Create a `THREE.Lensflare` and add three `LensflareElement`s with sizes `512/0.0`, `256/0.6`, `60/0.7`
    - Attach the flare to `lightPool.lights[0]` (the first pre-allocated PointLight)
    - _Requirements: 9.4, 9.5_

- [x] 9. Checkpoint — visual pipeline complete
  - All new classes (`ThreeRenderer`, `ThreeSceneAdapter`, `ModelToThreeConverter`, starfield, FX) are
    implemented and unit/property tests pass. Ask the user if questions arise before wiring into the game loop.

- [x] 10. Wire Three.js into `DSReference` and `DSMain.loop()`
  - [x] 10.1 Instantiate `ThreeRenderer` and `ThreeSceneAdapter` in `DSReference` constructor
    - Add `import { ThreeRenderer } from './ThreeRenderer.js'` and
      `import { ThreeSceneAdapter } from './ThreeSceneAdapter.js'` to `DSReference.js`
    - After the existing subsystem constructions, add:
      `DSReference.threeRenderer = new ThreeRenderer();`
      `DSReference.threeSceneAdapter = new ThreeSceneAdapter(DSReference.threeRenderer);`
    - Build the starfield once and add it to the scene:
      ```javascript
      const stars = buildStarfield(DSReference.renderer.starfield);
      DSReference.threeRenderer.threeScene.add(stars);
      ```
    - Call `DSReference.threeRenderer.setBackground('assets/images/background.jpg')`
    - Add `ThreeRenderer` and `ThreeSceneAdapter` to the `@property` JSDoc block for `DSReference`
    - _Requirements: 2.1, 2.6, 8.1–8.5, 10.4_

  - [x] 10.2 Add `threeSceneAdapter.update()` and `threeRenderer.render()` calls to `DSMain.loop()`
    - In `DSMain.loop()`, after `dsector.DSReference.virtualScreen.update()` and before the
      `runState` check, add:
      ```javascript
      dsector.DSReference.threeSceneAdapter.update(dsector.DSReference.scene);
      dsector.DSReference.threeRenderer.render();
      ```
    - Do NOT reorder any existing calls — only append the two new lines
    - _Requirements: 2.4, 10.4_

- [x] 11. Disable software renderer 3D path
  - [x] 11.1 Replace `Renderer.perspectiveProjection$sd$()` body with a no-op
    - In `Renderer.js`, replace the body of `perspectiveProjection$sd$(array, screenData, cwWindow)` with
      an early `return` and a debug log: `CWSYSTEM.Debug.println("perspectiveProjection$sd$: disabled, using ThreeRenderer")`
    - Keep `perspectiveProjection$()` (the no-argument overload) unchanged — it already does nothing
    - Do NOT remove any method signatures; callers in `DSecGame.js` and `DSecPlayWindow.js` must remain compilable
    - _Requirements: 10.2, 10.4_

  - [x] 11.2 Ensure game logic files have no Three.js imports
    - Search `DSecGame.js`, `DSecPlayer.js`, `DSecRound.js`, `DSecMissileManager.js`, `DSecBrain.js` for
      any accidental `import … from 'three'` statements and remove them if present
    - Verify `PositionedModel.intersectsWith()` still operates purely on `Matrix4f` and vertex data
    - _Requirements: 10.1, 10.2_

- [x] 12. Final checkpoint — full integration
  - Ensure all unit and property tests pass. Verify both canvases are present in the DOM. Confirm the
    game loop calls the Two new Three.js methods without errors. Ask the user if questions arise.

---

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP; they are not implemented automatically
- The design-specified property tests use **fast-check** (already referenced in the design testing strategy)
- All new files follow the existing `js/dsjs/` module pattern with named class exports
- The coordinate system is Z-up → Y-up via `threeScene.rotation.x = -Math.PI/2` applied once in
  `ThreeRenderer` constructor — never mix this with per-object Y/Z swaps
- `VirtualScreen.resetVirtualScreen()` changes (task 1.2) are the only modification to CWSYSTEM files;
  all other CWSYSTEM files are untouched per Requirements 10.3
- `Renderer.perspectiveProjection$sd$` is disabled (task 11.1) rather than deleted so existing call sites
  in `DSecGame` and `DSecPlayWindow` compile without modification

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2.1"] },
    { "id": 1, "tasks": ["1.2", "2.2", "2.3"] },
    { "id": 2, "tasks": ["1.3", "3.1"] },
    { "id": 3, "tasks": ["4.1", "7.1"] },
    { "id": 4, "tasks": ["4.2", "4.4", "4.5", "6.1"] },
    { "id": 5, "tasks": ["4.3", "4.6", "6.2", "8.1", "8.2"] },
    { "id": 6, "tasks": ["6.3", "6.4", "6.5"] },
    { "id": 7, "tasks": ["10.1"] },
    { "id": 8, "tasks": ["10.2", "11.1", "11.2"] }
  ]
}
```
