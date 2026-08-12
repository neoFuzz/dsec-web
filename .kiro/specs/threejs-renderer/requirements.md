# Requirements Document

## Introduction

dsec-web is a browser-based JavaScript port of a classic Java tank combat game. The entire 3D
rendering pipeline currently operates as a pure software rasterizer — triangles are projected
and shaded pixel-by-pixel in JavaScript, written into an `ImageData` buffer, and blitted to a
`<canvas>` element on every frame. No GPU is involved.

This feature replaces that software renderer with a Three.js (WebGL) renderer, moving all 3D
projection, shading, z-buffering, and special effects to the GPU. The goal is a significant
performance improvement and a path to modern rendering features — while ensuring the game plays
and looks identically, with zero changes to game logic, physics, collision detection, or the
CWSYSTEM GUI/HUD layer.

---

## Glossary

| Term | Definition |
|------|------------|
| Software rasterizer | The current `Renderer.perspectiveProjection$sd$()` + `VirtualScreen.renderPolygon()` pipeline that draws triangles via CPU into a pixel array |
| Three.js | A JavaScript 3D library that wraps WebGL |
| `PositionedModel` | A world-space instance of a 3D model with position, rotation, and asset reference |
| `Model3DMatrix` | The parsed asset data structure loaded from XML model files |
| `PolygonGroup` | A named, visibility-controlled collection of triangles with lighting parameters |
| `Scene` | The per-frame game scene container holding camera state and the set of `PositionedModel`s |
| `LightManager` | Collects and transforms `InbuiltLight` sources for use by the renderer each frame |
| `VirtualScreen` | The CWSYSTEM software rendering surface for the 2D GUI, menus, HUD, and fonts |
| `DSReference` | Singleton registry providing access to all subsystems |
| LOD | Level of Detail — using lower-polygon representations for distant objects |
| `ThreeRenderer` | New class owning `THREE.WebGLRenderer`, `THREE.PerspectiveCamera`, and the Three.js scene |
| `ThreeSceneAdapter` | New class that reads game `Scene` data each frame and drives the Three.js scene |
| `ModelToThreeConverter` | New class that converts `Model3DMatrix` asset data to `THREE.BufferGeometry` / `THREE.LOD` |
| `LightPool` | Pre-allocated pool of `THREE.PointLight` objects synced from `LightManager` each frame |

---

## Requirements

### Requirement 1: Dual-Canvas HTML Structure

**User Story:** As a developer, I want two layered canvas elements so that the Three.js 3D
scene renders behind the existing GUI canvas without breaking any CWSYSTEM window rendering.

#### Acceptance Criteria

1. WHEN the game page loads THEN a `<canvas id="threeCanvas">` element SHALL exist in the DOM
   with `z-index: 0`, positioned at the same coordinates as `<canvas id="3dSpace">`.
2. WHEN the game page loads THEN `<canvas id="3dSpace">` SHALL have `z-index: 1` and its
   `getContext('2d')` call SHALL include `{ alpha: true }` so the back canvas shows through
   undrawn regions.
3. WHEN `VirtualScreen.resetVirtualScreen()` runs THEN every pixel in the background buffer
   SHALL be set to `0x00000000` (fully transparent RGBA) rather than blitting `background.jpg`.
4. WHEN the game is running THEN `assets/images/background.jpg` SHALL be loaded by Three.js as
   `threeScene.background`, replacing its previous role in `VirtualScreen`.
5. WHEN both canvases are active THEN the GUI windows, fonts, and HUD elements rendered by
   `VirtualScreen` SHALL appear correctly composited on top of the Three.js 3D content.

---

### Requirement 2: ThreeRenderer Component

**User Story:** As a developer, I want a `ThreeRenderer` class that owns the WebGL renderer
and camera so that the Three.js rendering lifecycle is managed in one place and integrated
cleanly into the existing game loop.

#### Acceptance Criteria

1. WHEN `ThreeRenderer` is constructed THEN it SHALL create a `THREE.WebGLRenderer` targeting
   `<canvas id="threeCanvas">` with `antialias: true`.
2. WHEN `ThreeRenderer` is constructed THEN it SHALL create a `THREE.PerspectiveCamera` with
   vertical FOV of `73.7°`, aspect ratio `800/600`, near plane `0.1`, and far plane `10000`.
3. WHEN `ThreeRenderer.render()` is called THEN it SHALL invoke
   `WebGLRenderer.render(threeScene, camera)`.
4. WHEN `DSMain.loop()` runs THEN it SHALL call `threeSceneAdapter.update()` followed by
   `threeRenderer.render()` after `virtualScreen.update()` on every frame.
5. WHEN `ThreeRenderer` cannot find `<canvas id="threeCanvas">` in the DOM THEN it SHALL
   throw a descriptive error message matching the existing `alertManager.messageQueued()` pattern.
6. WHEN `ThreeRenderer.setBackground(url)` is called THEN it SHALL use `THREE.TextureLoader`
   to load the texture and assign it to `threeScene.background`.

---

### Requirement 3: ThreeSceneAdapter — Per-Frame Scene Sync

**User Story:** As a developer, I want a `ThreeSceneAdapter` that reads game `Scene` data and
updates the Three.js scene each frame so that 3D models appear at the correct world positions
without touching any game logic code.

#### Acceptance Criteria

1. WHEN `ThreeSceneAdapter.update(dsScene)` is called THEN it SHALL add a `THREE.Object3D`
   for every `PositionedModel` in `dsScene.positionedModels()` that does not already have one.
2. WHEN a `PositionedModel` is no longer in `dsScene.positionedModels()` THEN its corresponding
   `THREE.Object3D` SHALL be removed from the Three.js scene within the same frame.
3. WHEN `update()` completes THEN the set of keys in the internal `meshMap` SHALL equal exactly
   the set of names from `dsScene.positionedModels().map(pm => pm.name())`.
4. WHEN positioning a `THREE.Object3D` THEN the adapter SHALL apply `PositionedModel.rotation`
   (a `Matrix4f`) converted to `THREE.Matrix4` and set `PositionedModel.x/y/z` as the position.
5. WHEN the coordinate system transform is applied THEN only the scene root rotation
   (`threeScene.rotation.x = -Math.PI/2`) SHALL handle Z-up to Y-up mapping — no per-object
   Y/Z coordinate swaps SHALL exist anywhere in `ThreeSceneAdapter`.
6. WHEN `DSReference.scene` is cleared and rebuilt by `DSecGame.respondToGameTick()` THEN
   `ThreeSceneAdapter` SHALL reflect the updated model set on the same frame without accumulating
   stale objects.

---

### Requirement 4: Matrix4f to THREE.Matrix4 Conversion

**User Story:** As a developer, I want a `matrix4fToThree()` utility function so that the game's
custom `Matrix4f` rotation/transform data can be applied to Three.js objects without errors or
visual artifacts.

#### Acceptance Criteria

1. WHEN `matrix4fToThree(m4f)` is called with a `Matrix4f` THEN it SHALL return a `THREE.Matrix4`
   representing the same linear transform.
2. WHEN `matrix4fToThree` is applied to a pure rotation matrix THEN the resulting
   `THREE.Matrix4` SHALL have a determinant within `1e-5` of `1.0`, confirming no scaling or
   shearing is introduced.
3. WHEN `matrix4fToThree` is applied to `Matrix4f.rotationZMatrix(Math.PI/4)` and a known vertex
   is transformed THEN the output SHALL match the result of `vertex.transform(m4f)` to within
   floating-point precision.
4. WHEN `matrix4fToThree` is called THEN the input `Matrix4f` SHALL NOT be mutated.

---

### Requirement 5: Model Conversion to BufferGeometry with LOD

**User Story:** As a developer, I want `ModelToThreeConverter` to convert `Model3DMatrix` assets
to `THREE.LOD` objects at load time so that game models render in Three.js with correct geometry,
materials, and level-of-detail switching.

#### Acceptance Criteria

1. WHEN `ModelToThreeConverter.convert(model3DMatrix)` is called for the first time for a given
   model THEN it SHALL build a `THREE.LOD` containing one `THREE.Group` per distinct detail level
   found in the model's `PolygonGroup` names.
2. WHEN `ModelToThreeConverter.convert()` is called more than once for the same `model3DMatrix`
   THEN it SHALL return the same `THREE.LOD` instance (reference equality) without rebuilding
   geometry.
3. WHEN converting a `PolygonGroup` THEN a `THREE.BufferGeometry` SHALL be built with
   non-indexed `position`, `normal`, and `color` attributes, containing 3 vertices × 3 components
   per polygon.
4. WHEN computing normals THEN each polygon's flat face normal SHALL be derived from the cross
   product of its two edge vectors and shall be unit-length.
5. WHEN the `PolygonGroup` has `reflection` in range 0–100 THEN the `MeshPhongMaterial`
   `shininess` SHALL equal `(reflection / 100) * 128`.
6. WHEN any polygon in a `PolygonGroup` has `alpha < 255` THEN the material for that group SHALL
   have `transparent: true`.
7. WHEN a `PolygonGroup` has `transposedRepresentations` THEN each representation SHALL become a
   child `THREE.Mesh` inside a `THREE.Group` with its own local `THREE.Matrix4` from
   `representation.transformationMatrix`.
8. WHEN a `PolygonGroup` name contains a recognized detail level (0–5) THEN it SHALL be added to
   the LOD at distance `[0, 150, 400, 800, 800, 800][level]`. Unrecognized levels SHALL default
   to distance `800`.

---

### Requirement 6: Camera Synchronisation

**User Story:** As a developer, I want the Three.js camera to mirror the game's `Scene` camera
state each frame so that the 3D view matches the game camera modes (overhead, cyclic pan,
follow-player) without any game logic changes.

#### Acceptance Criteria

1. WHEN `ThreeSceneAdapter.syncCamera(dsScene)` is called THEN the Three.js camera
   `position` SHALL equal `(dsScene.cameraX, dsScene.cameraY, dsScene.cameraZ)`.
2. WHEN `syncCamera` is called THEN the camera orientation SHALL be derived from
   `dsScene.cameraRotation` converted to `THREE.Matrix4`, with a 180° Y-rotation correction
   applied to account for the +Z vs −Z camera looking direction difference.
3. WHEN `dsScene.cameraRotation.inverse()` returns `null` or `undefined` (non-invertible matrix)
   THEN the camera update SHALL be skipped for that frame and the camera SHALL remain at its
   last valid orientation.
4. WHEN `CWSYSTEM.Environment.perspectiveViewFlipX$()` or `perspectiveViewFlipY$()` returns `-1`
   THEN the camera projection matrix SHALL be adjusted to flip the corresponding axis.

---

### Requirement 7: Lighting Translation

**User Story:** As a developer, I want the Three.js scene to be lit by a pool of point lights
derived from `LightManager` so that tank, jewel, and explosion lighting appear in the 3D scene
on each frame.

#### Acceptance Criteria

1. WHEN `LightPool` is constructed THEN it SHALL pre-allocate exactly 50 `THREE.PointLight`
   objects and add them all to the Three.js scene.
2. WHEN `LightPool.sync(lightManager)` is called THEN the first
   `min(numberOfLightsInRenderingScene, 50)` lights SHALL have `visible = true` with position
   and color set from the `lightManager` arrays.
3. WHEN `LightPool.sync` is called THEN lights beyond `numberOfLightsInRenderingScene` SHALL
   have `visible = false`.
4. WHEN a light's color is set THEN red, green, and blue values from `lightManager.lightRed/Green/Blue`
   (in 0–100 range) SHALL be divided by 100 to produce Three.js `Color` components in 0–1 range.
5. WHEN `LightPool.syncAmbient(lightManager)` is called THEN the `THREE.AmbientLight` color
   SHALL be derived from `lightManager.ambientRed/Green/Blue / 100`.
6. WHEN `DSecFadingLight` instances add lights to `LightManager` THEN they SHALL appear in the
   Three.js scene automatically via the existing `LightPool.sync()` call with no additional code.

---

### Requirement 8: Starfield Replacement

**User Story:** As a developer, I want the 15,000-star starfield to render as a `THREE.Points`
object so that the CPU-intensive per-pixel star draw loop is eliminated while preserving the
visual appearance of the starfield background.

#### Acceptance Criteria

1. WHEN `buildStarfield(starfield)` is called THEN it SHALL return a `THREE.Points` object
   containing exactly `starfield.numberOfStars` points.
2. WHEN the starfield is built THEN each point's position SHALL match the corresponding
   `starfield.star[i].x/y/z` values from the existing `Starfield` data structure.
3. WHEN the starfield is rendered THEN `PointsMaterial.sizeAttenuation` SHALL be `false` so
   stars appear at a constant screen-space size regardless of camera distance.
4. WHEN the game loop runs THEN the starfield object SHALL NOT require per-frame position updates;
   the existing camera rotation already produces the correct apparent rotation of the star field.
5. WHEN `Renderer.drawStarfield()` is replaced THEN the existing `Starfield` object SHALL remain
   in memory as its `star[]` data is the source for the `THREE.Points` geometry.

---

### Requirement 9: Shield and Lens Flare Special Effects

**User Story:** As a developer, I want shield glows and lens flares rendered as Three.js sprites
and lensflare objects so that these visual effects work in the WebGL pipeline without the
CPU-based pixel compositing from `DSecSpecialEffect`.

#### Acceptance Criteria

1. WHEN a player's `shieldActive()` returns `true` THEN a `THREE.Sprite` with
   `assets/images/shield.png` and `THREE.AdditiveBlending` SHALL be visible at the player's
   screen position.
2. WHEN a shield sprite is rendered THEN its `opacity` SHALL be `0.5 + 0.5 * Math.random()`
   to replicate the existing animated glow effect.
3. WHEN a player's `shieldActive()` returns `false` THEN the corresponding shield sprite SHALL
   have `visible = false`.
4. WHEN lens flares are configured THEN a `THREE.Lensflare` from
   `three/examples/jsm/objects/Lensflare.js` SHALL be used with the three existing flare images
   (`mediumLensFlare.jpg`, `smallLensFlare.jpg`, `tinyLensFlare.jpg`).
5. WHEN texture loading fails for any effect asset THEN the failure SHALL be logged as a console
   warning and the game SHALL continue without the effect rather than throwing an error.

---

### Requirement 10: Game Logic and Collision Detection Preserved

**User Story:** As a developer, I want all game logic, physics, AI, and collision detection
to be completely unaffected by the renderer migration so that gameplay is identical before
and after the change.

#### Acceptance Criteria

1. WHEN the Three.js renderer is active THEN `PositionedModel.intersectsWith()` SHALL produce
   identical results to its pre-migration behaviour, because it operates in game world space
   using `Matrix4f` and vertex data with no Three.js dependency.
2. WHEN the Three.js renderer is active THEN `DSecGame`, `DSecPlayer`, `DSecRound`,
   `DSecMissileManager`, and `DSecBrain` SHALL have no imports from or references to Three.js.
3. WHEN the Three.js renderer is active THEN all `VirtualScreen` GUI rendering (windows, fonts,
   buttons, HUD) SHALL continue to function without modification.
4. WHEN the Three.js renderer is active THEN `DSMain.loop()` SHALL call the same game tick
   methods in the same order as before, with the Two new Three.js calls appended at the end.
5. WHEN the `ModelLoader` cache is used THEN the cached `Model3DMatrix` data SHALL be shared
   between the collision detection path and the `ModelToThreeConverter` without conflict.
