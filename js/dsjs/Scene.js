import {dsector} from './dsector.js';

/**
 * Class representing a Scene.
 *
 * @property {Map<string, dsector.PositionedModel>} __positionedModels - The positioned models in the scene.
 * @property {number} cameraX - The x-coordinate of the camera.
 * @property {number} cameraY - The y-coordinate of the camera.
 * @property {number} cameraZ - The z-coordinate of the camera.
 * @property {dsector.Matrix4f|null} cameraRotation - The camera rotation matrix.
 * @property {dsector.LightManager|null} lightManager - The light manager.
 *
 * @example
 * let scene = new dsector.Scene();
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
export class Scene {
    /**
     * Creates an instance of Scene.
     */
    constructor() {
        this.__positionedModels = null;
        this.cameraX = 0.0;
        this.cameraY = 0.0;
        this.cameraZ = 0.0;
        this.cameraRotation = null;
        this.lightManager = null;
        // Persistent flat light buffer — reused every frame to avoid per-frame allocation.
        // addStaticLight() pushes into this; syncWorld reads from it.
        this._staticLights = [];
        this._staticLightCount = 0;

        this.clearScene();
    }

    /**
     * Clears the scene and initializes default objects.
     */
    clearScene() {
        if (this.__positionedModels == null) {
            // First-time initialisation — allocate everything once.
            this.__positionedModels = new Map();
            this.cameraRotation = new dsector.Matrix4f();
            this.lightManager = new dsector.LightManager(this);
            // Keep a legacy staticLights PositionedModel for any code that still reads it.
            const positionedModel = new dsector.PositionedModel(
                "staticLights",
                new dsector.Model3DMatrix(),
                new dsector.Matrix4f(),
                0.0, 0.0, 0.0
            );
            this.addPositionedModel(positionedModel);
        } else {
            // Per-frame clear — only reset what changes each frame.
            // cameraRotation and lightManager are reused; cameraRotation is always
            // overwritten in respondToGameTick before being read, and lightManager's
            // ambient values never change from their constructor defaults.
            this.__positionedModels.clear();
        }
        // Reset light buffer (O(1) — no allocations).
        this._staticLightCount = 0;
    }

    /**
     * Adds a positioned model to the scene.
     *
     * @param {dsector.PositionedModel} positionedModel - The positioned model to add.
     */
    addPositionedModel(positionedModel) {
        this.__positionedModels.set(positionedModel.name(), positionedModel);
    }

    /**
     * Adds a static light to the "staticLights" positioned model.
     *
     * @param {number} x - The x-coordinate of the light.
     * @param {number} y - The y-coordinate of the light.
     * @param {number} z - The z-coordinate of the light.
     * @param {number} red - The red color component.
     * @param {number} green - The green color component.
     * @param {number} blue - The blue color component.
     */
    addStaticLight(x, y, z, red, green, blue) {
        // Write into the persistent flat buffer — no allocation.
        const i = this._staticLightCount;
        if (i >= this._staticLights.length) {
            this._staticLights.push({ x, y, z, r: red, g: green, b: blue });
        } else {
            const sl = this._staticLights[i];
            sl.x = x; sl.y = y; sl.z = z;
            sl.r = red; sl.g = green; sl.b = blue;
        }
        this._staticLightCount++;
    }

    /**
     * Removes a positioned model from the scene by its name.
     *
     * @param {string} modelName - The name of the model to remove.
     */
    removePositionedModel(modelName) {
        this.__positionedModels.delete(modelName);
    }

    /**
     * Gets a positioned model by its name.
     *
     * @param {string} model - The name of the model.
     * @returns {dsector.PositionedModel|undefined} The positioned model, or undefined if not found.
     */
    getPositionedModel(model) {
        return this.__positionedModels.get(model);
    }

    /**
     * Gets all positioned models in the scene.
     *
     * @returns {Iterable<dsector.PositionedModel>} The positioned models.
     */
    positionedModels() {
        return this.__positionedModels.values();
    }
}