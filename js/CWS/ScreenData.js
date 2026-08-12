/**
 * Class representing screen data. The point array will contain [CWColor]{@link CWSYSTEM.CWColor} data.
 *
 * @property {Array<CWSYSTEM.CWColor>} point - A multidimensional array representing the screen data.
 * @property {number} width - The width of the screen.
 * @property {number} height - The height of the screen.
 * @property {string} description - The description of the screen.
 *
 * @since    1.0.0
 * @access   public
 * @class
 *
 * @memberof CWSYSTEM
 *
 * @author   neoFuzz
 * @link     https://github.com/neoFuzz/dsec-web
 * @license  AGPLv3
 */
export class ScreenData {
    /**
     Creates an instance of ScreenData.
     @param {number} width - The width of the screen.
     @param {number} height - The height of the screen.
     @param {string} [description=null] - The description of the screen.
     */
    constructor(width, height, description) {
        this.description = description ?? null;
        this.width  = width  | 0;
        this.height = height | 0;
        // Flat typed array — vastly faster than a jagged JS array for bulk pixel work.
        // Access: buf[y * width + x] instead of point[y][x].
        // The `point` proxy preserves the existing point[y][x] API across the codebase.
        this._buf = new Int32Array(width * height);
        const w = this.width;
        const buf = this._buf;
        // Proxy each row as a view into the flat buffer.
        // Row objects are cached so they're created once per ScreenData, not per access.
        this._rows = new Array(height);
        for (let y = 0; y < height; y++) {
            // Int32Array subarray shares the same underlying ArrayBuffer — no copy.
            this._rows[y] = buf.subarray(y * w, (y + 1) * w);
        }
        this.point = this._rows;
    }

    /**
     * Returns the description of the screen.
     *
     * @public
     * @returns {string|null}
     */
    getDescription() {
        return this.description;
    }
}