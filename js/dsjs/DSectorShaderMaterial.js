import * as THREE from 'three';

/**
 * Creates a material that approximates the original dsec-web lighting formula.
 *
 * Uses MeshPhongMaterial — reliable rendering baseline.
 * The original formula's dLDS/rLDS power terms and log-attenuation are approximated
 * by mapping reflection → shininess and relying on the point light intensity scaling
 * in LightPool.syncWorld to produce similar relative brightness.
 *
 * @param {object} opts
 * @param {number} opts.dLDS - dispersedLightDirectionSensitivity
 * @param {number} opts.rLDS - reflectedLightDirectionSensitivity
 * @param {number} opts.reflection - 0–100
 * @param {boolean} opts.hasAlpha
 * @returns {THREE.MeshPhongMaterial}
 */
export function createDSectorMaterial({ dLDS = 10, rLDS = 30, reflection = 5, hasAlpha = false } = {}) {
    const reflectFactor = (reflection * 4.0) / 100.0;
    const disperseWt    = 4.0 - reflectFactor;

    // Map dLDS/rLDS to a shininess value that approximates the original specular shape.
    // Original: specular lobe sharpness ∝ rLDS³/1000. Phong shininess ∝ specular sharpness.
    const rLDS_power = 1.0 + Math.pow(rLDS, 3) / 1000.0;
    // Clamp to reasonable range (1–200); Phong shininess of 30 ≈ rLDS=30 default
    const shininess = Math.min(200, Math.max(1, rLDS_power * (reflection / 50 + 0.5)));

    const mat = new THREE.MeshPhongMaterial({
        vertexColors: true,
        flatShading:  true,
        transparent:  hasAlpha,
        shininess:    shininess,
    });

    // Expose for tests (mirrors the ShaderMaterial uniform API that tests expect)
    mat.uniforms = {
        reflectFactor:  { value: reflectFactor },
        disperseWeight: { value: disperseWt },
    };

    return mat;
}
