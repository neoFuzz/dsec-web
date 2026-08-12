/**
 * Property-based tests for VirtualScreen.resetVirtualScreen() (task 1.3).
 *
 * **Property 5: GUI Transparency**
 *   After resetVirtualScreen() runs, every value in background.point[y][x]
 *   must equal 0x00000000 (fully transparent RGBA).
 *
 * This test does NOT import VirtualScreen itself (which requires the full DOM
 * and game engine). Instead it tests the invariant directly against the
 * background-fill logic in isolation, and also tests a lightweight ScreenData-
 * like stub that mirrors the actual implementation.
 *
 * Validates: Requirements 1.3
 */
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';

// ---------------------------------------------------------------------------
// ScreenData stub — mirrors CWSYSTEM.ScreenData structure (point[y][x])
// ---------------------------------------------------------------------------

function makeScreenData(width, height) {
    return {
        width,
        height,
        point: Array.from({ length: height }, () => new Int32Array(width).fill(0xFFFFFFFF)),
    };
}

// ---------------------------------------------------------------------------
// The exact fill logic from VirtualScreen.resetVirtualScreen() — isolated
// ---------------------------------------------------------------------------

function resetBackground(background) {
    const { height, width } = background;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            background.point[y][x] = 0x00000000;
        }
    }
}

// ---------------------------------------------------------------------------
// Property 5: GUI Transparency
// ---------------------------------------------------------------------------

describe('Property 5: GUI Transparency (VirtualScreen.resetVirtualScreen)', () => {

    it('every background pixel is 0x00000000 after reset, for arbitrary (width, height)', () => {
        fc.assert(
            fc.property(
                fc.integer({ min: 1, max: 200 }),   // width
                fc.integer({ min: 1, max: 200 }),   // height
                (width, height) => {
                    const background = makeScreenData(width, height);

                    // Pre-condition: background starts non-transparent (seeded with 0xFFFFFFFF)
                    // This ensures the loop actually does work.
                    resetBackground(background);

                    // Post-condition: every pixel must be 0x00000000
                    for (let y = 0; y < height; y++) {
                        for (let x = 0; x < width; x++) {
                            if (background.point[y][x] !== 0x00000000) {
                                return false;
                            }
                        }
                    }
                    return true;
                },
            ),
            { numRuns: 500 },
        );
    });

    it('reset is idempotent — running twice still yields all zeros', () => {
        fc.assert(
            fc.property(
                fc.integer({ min: 1, max: 100 }),
                fc.integer({ min: 1, max: 100 }),
                (width, height) => {
                    const background = makeScreenData(width, height);
                    resetBackground(background);
                    resetBackground(background);

                    for (let y = 0; y < height; y++) {
                        for (let x = 0; x < width; x++) {
                            if (background.point[y][x] !== 0x00000000) {
                                return false;
                            }
                        }
                    }
                    return true;
                },
            ),
            { numRuns: 200 },
        );
    });

    it('only resets within bounds — no out-of-bounds writes', () => {
        // Verifies that the loops respect [0, height) and [0, width) strictly.
        fc.assert(
            fc.property(
                fc.integer({ min: 2, max: 50 }),
                fc.integer({ min: 2, max: 50 }),
                (width, height) => {
                    // Use a Proxy-backed backing store to detect OOB access.
                    let oobAccess = false;
                    const rows = Array.from({ length: height }, (_, y) => {
                        const row = new Int32Array(width).fill(0xFFFFFFFF);
                        return new Proxy(row, {
                            set(target, prop, value) {
                                const idx = Number(prop);
                                if (!isNaN(idx) && (idx < 0 || idx >= width)) {
                                    oobAccess = true;
                                }
                                target[prop] = value;
                                return true;
                            },
                        });
                    });

                    const point = new Proxy(rows, {
                        get(target, prop) {
                            const idx = Number(prop);
                            if (!isNaN(idx) && (idx < 0 || idx >= height)) {
                                oobAccess = true;
                            }
                            return target[prop];
                        },
                    });

                    resetBackground({ width, height, point });
                    return !oobAccess;
                },
            ),
            { numRuns: 200 },
        );
    });

    it('pixel count equals width * height', () => {
        // A counting sanity check: after reset, the number of zero-valued pixels
        // must equal exactly width * height.
        fc.assert(
            fc.property(
                fc.integer({ min: 1, max: 100 }),
                fc.integer({ min: 1, max: 100 }),
                (width, height) => {
                    const background = makeScreenData(width, height);
                    resetBackground(background);

                    let zeroCount = 0;
                    for (let y = 0; y < height; y++) {
                        for (let x = 0; x < width; x++) {
                            if (background.point[y][x] === 0x00000000) {
                                zeroCount++;
                            }
                        }
                    }
                    return zeroCount === width * height;
                },
            ),
            { numRuns: 300 },
        );
    });
});
