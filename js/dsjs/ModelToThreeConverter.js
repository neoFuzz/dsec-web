import * as THREE from 'three';
import {dsector} from './dsector.js';
import {matrix4fToThree} from './matrix4fToThree.js';
import {createDSectorMaterial} from './DSectorShaderMaterial.js';

/**
 * LOD distances indexed by detail level (0–5).
 * THREE.LOD shows a level when the camera is CLOSER than the specified distance.
 * Level 0 = highest detail, shown up to 150 units away.
 * Higher levels shown at greater distances.
 * Levels beyond index 5 default to distance 10000.
 */
const LOD_DISTANCES = [150, 400, 800, 1600, 3200, 6400];

/**
 * Converts {@link dsector.Model3DMatrix} asset data to a {@link THREE.LOD} object containing
 * one {@link THREE.Group} per distinct detail level. Results are cached so geometry is only
 * built once per unique model filepath.
 *
 * @property {Map<string, THREE.LOD>} modelCache - Cache keyed by
 *   `model3DMatrix.absoluteFilepath`. Subsequent calls for the same model return the
 *   identical `THREE.LOD` instance without rebuilding geometry.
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
export class ModelToThreeConverter {
    constructor() {
        /**
         * Cache of converted LODs, keyed by `model3DMatrix.absoluteFilepath`.
         * @type {Map<string, THREE.LOD>}
         */
        this.modelCache = new Map();
    }

    /**
     * Converts a `Model3DMatrix` to a `THREE.LOD` with one {@link THREE.Group} per distinct
     * detail level found among the model's `PolygonGroup` names.
     *
     * Subsequent calls with the same `model3DMatrix` (same `absoluteFilepath`) return the
     * cached instance — no geometry is rebuilt.
     *
     * @param {dsector.Model3DMatrix} model3DMatrix - The model asset to convert.
     * @returns {THREE.LOD} A cached or newly built LOD object.
     */
    convert(model3DMatrix) {
        const key = model3DMatrix.absoluteFilepath;

        if (this.modelCache.has(key)) {
            return this.modelCache.get(key);
        }

        // Use a plain Group — simpler and always visible at any distance.
        const group = new THREE.Group();

        const iter = new dsector.PolygonIterator(
            model3DMatrix,
            dsector.PolygonIterator.VISIBLE_POLYGON_GROUPS
        );

        // Collect visible polygon groups for rendering.
        // Naming convention: "ghost" alone = collision-only geometry, skip it.
        // "ghost, detail=N" or "ghost,detail=N" = renderable geometry, include it.
        // Rule: skip if name contains "ghost" but NOT "detail=".
        const visible = [];
        while (true) {
            const pg = iter.nextPolygonGroup();
            if (pg == null) break;
            if (pg.name != null) {
                const lower = pg.name.toLowerCase();
                if (lower.includes('ghost') && !lower.includes('detail=')) continue;
            }
            visible.push(pg);
        }

        // Find the lowest (most-detailed) level among visible groups
        let minLevel = Infinity;
        for (const pg of visible) {
            const level = dsector.Model3DMatrix.getDetailCategoryFromPolygonGroupName(pg.name);
            if (level < minLevel) minLevel = level;
        }
        if (minLevel === Infinity) minLevel = 0;

        for (const pg of visible) {
            const level = dsector.Model3DMatrix.getDetailCategoryFromPolygonGroupName(pg.name);
            if (level === minLevel) {
                group.add(this.polygonGroupToGroup(pg));
            }
        }

        this.modelCache.set(key, group);
        return group;
    }

    /**
     * Converts a single {@link dsector.PolygonGroup} to a {@link THREE.Group}.
     *
     * The group always contains a base {@link THREE.Mesh} built from the polygon group's
     * triangles. If the polygon group has `transposedRepresentations`, each one is added as
     * an additional child mesh with its own local matrix.
     *
     * **Geometry layout (non-indexed):** 3 vertices × 3 components per polygon for each of
     * `position`, `normal`, and `color` attributes.
     *
     * **Normal computation:** Flat face normal via the cross product of the two edge vectors
     * from `v1`. The result is normalised; a zero-length cross product (degenerate triangle)
     * uses a fallback normal of `(0, 0, 1)` to avoid `NaN` values in the buffer.
     *
     * @param {dsector.PolygonGroup} pg - The polygon group to convert.
     * @returns {THREE.Group} A group containing the base mesh and any transposed meshes.
     */
    polygonGroupToGroup(pg) {
        const group = new THREE.Group();

        // Only add the base (direct) mesh if directRepresentation is visible.
        // directRepresentationVisibility="false" means only the transposed copies render.
        if (pg.directRepresentation == null || pg.directRepresentation.visible()) {
            group.add(this._buildMesh(pg));
        }

        if (pg.transposedRepresentations != null && pg.transposedRepresentations.length > 0) {
            for (const rep of pg.transposedRepresentations) {
                // Skip invisible representations
                if (!rep.visible()) continue;

                const repMesh = this._buildMesh(pg);
                // Apply C * M * C^-1 where C swaps game Y↔Z (C = C^-1 for this transform).
                // _buildMesh already remaps vertices by C, so the rep matrix must be
                // conjugated by C to operate correctly in THREE space.
                // C * M * C^-1: swap rows 1↔2 of M, then swap cols 1↔2 of result.
                // With e = M.element[col][row] (game space):
                //   row0: [e[0][0], e[2][0], e[1][0], e[3][0]]   ← swap cols 1↔2
                //   row1: [e[0][2], e[2][2], e[1][2], e[3][2]]   ← was row2, swap cols 1↔2
                //   row2: [e[0][1], e[2][1], e[1][1], e[3][1]]   ← was row1, swap cols 1↔2
                // Translation: C*(tx,ty,tz) = (tx, tz, ty)
                const e = rep.transformationMatrix.element;
                repMesh.matrix.copy(new THREE.Matrix4().set(
                     e[0][0],  e[2][0],  e[1][0],  e[3][0],
                     e[0][2],  e[2][2],  e[1][2],  e[3][2],
                     e[0][1],  e[2][1],  e[1][1],  e[3][1],
                     0,        0,        0,         1
                ));
                repMesh.matrixAutoUpdate = false;
                repMesh.matrixWorldNeedsUpdate = true;
                group.add(repMesh);
            }
        }

        return group;
    }

    /**
     * Builds a `THREE.Mesh` from the polygons of a `PolygonGroup`.
     *
     * @private
     * @param {dsector.PolygonGroup} pg - Source polygon group.
     * @returns {THREE.Mesh}
     */
    _buildMesh(pg) {
        const polygons = pg.polygons;
        const n = polygons.length;

        // 3 vertices per polygon, 3 components per vertex attribute
        const positions = new Float32Array(n * 9);
        const normals   = new Float32Array(n * 9);
        const colors    = new Float32Array(n * 9);

        let hasAlpha = false;

        for (let i = 0; i < n; i++) {
            const poly = polygons[i];
            const base = i * 9;

            // Positions — remap game Z-up → THREE Y-up: (x, y, z) → (x, z, y)
            // Swap v2↔v3 to reverse winding order, which corrects for the handedness
            // change caused by the Y↔Z axis swap (right-handed → left-handed → right-handed).
            positions[base + 0] =  poly.v1.x;
            positions[base + 1] =  poly.v1.z;
            positions[base + 2] =  poly.v1.y;
            positions[base + 3] =  poly.v3.x;   // v3 before v2
            positions[base + 4] =  poly.v3.z;
            positions[base + 5] =  poly.v3.y;
            positions[base + 6] =  poly.v2.x;   // v2 after v3
            positions[base + 7] =  poly.v2.z;
            positions[base + 8] =  poly.v2.y;

            // Edge vectors in THREE space (v1→v3 and v1→v2 after swap)
            const ax = positions[base + 3] - positions[base + 0];
            const ay = positions[base + 4] - positions[base + 1];
            const az = positions[base + 5] - positions[base + 2];
            const bx = positions[base + 6] - positions[base + 0];
            const by = positions[base + 7] - positions[base + 1];
            const bz = positions[base + 8] - positions[base + 2];

            let nx = ay * bz - az * by;
            let ny = az * bx - ax * bz;
            let nz = ax * by - ay * bx;
            let len = Math.sqrt(nx * nx + ny * ny + nz * nz);
            if (len === 0) {
                nx = 0; ny = 1; nz = 0; len = 1;
            }
            const invLen = 1 / len;
            const fnx = nx * invLen;
            const fny = ny * invLen;
            const fnz = nz * invLen;

            // Same normal for all 3 vertices (flat shading)
            normals[base + 0] = fnx; normals[base + 1] = fny; normals[base + 2] = fnz;
            normals[base + 3] = fnx; normals[base + 4] = fny; normals[base + 5] = fnz;
            normals[base + 6] = fnx; normals[base + 7] = fny; normals[base + 8] = fnz;

            // Per-vertex color from polygon base color (same for all 3 verts)
            const r = poly.color.red()   / 255;
            const g = poly.color.green() / 255;
            const b = poly.color.blue()  / 255;

            colors[base + 0] = r; colors[base + 1] = g; colors[base + 2] = b;
            colors[base + 3] = r; colors[base + 4] = g; colors[base + 5] = b;
            colors[base + 6] = r; colors[base + 7] = g; colors[base + 8] = b;

            if (poly.color.alpha() < 255) {
                hasAlpha = true;
            }
        }

        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geo.setAttribute('normal',   new THREE.BufferAttribute(normals,   3));
        geo.setAttribute('color',    new THREE.BufferAttribute(colors,    3));

        // Use the custom dsector shader that replicates the original lighting formula
        // with log-attenuation, dLDS/rLDS power terms, and channel overflow.
        const mat = createDSectorMaterial({
            dLDS:       pg.dispersedLightDirectionSensitivity ?? 10,
            rLDS:       pg.reflectedLightDirectionSensitivity ?? 30,
            reflection: pg.reflection ?? 5,
            hasAlpha:   hasAlpha,
        });

        return new THREE.Mesh(geo, mat);
    }
}
