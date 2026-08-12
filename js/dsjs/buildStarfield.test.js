/**
 * Unit tests for buildStarfield() and Starfield constructor bug fix.
 *
 * Covers:
 * - buildStarfield: point count matches numberOfStars
 * - buildStarfield: position buffer packs x/y/z correctly
 * - buildStarfield: PointsMaterial.sizeAttenuation === false
 * - buildStarfield: material color is white (0xffffff)
 * - buildStarfield: returns a THREE.Points instance
 * - Starfield: every star[] entry is non-null (regression for loop bug)
 * - Starfield: twinkle[] length matches numberOfStars
 * - Starfield: counts that are not multiples of 50 are fully initialized
 */
import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Mock dsector so we can import buildStarfield without the full game engine.
// VectorInR3 needs real x/y/z values — give it a trivial stub.
// ---------------------------------------------------------------------------

vi.mock('./dsector.js', () => ({
    dsector: {
        VectorInR3: class {
            constructor(x, y, z) { this.x = x; this.y = y; this.z = z; }
            rotateAroundAxis() {}
            rotateAroundAxisWithCosSin() {}
        },
    },
}));

const { buildStarfield } = await import('./ThreeRenderer.js');
const { Starfield }      = await import('./Starfield.js');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Build a minimal hand-crafted starfield stub with known x/y/z values. */
function makeStarfieldStub(n) {
    return {
        numberOfStars: n,
        star: Array.from({ length: n }, (_, i) => ({ x: (i + 1) * 1.0, y: (i + 1) * 2.0, z: (i + 1) * 3.0 })),
    };
}

// ---------------------------------------------------------------------------
// buildStarfield tests
// ---------------------------------------------------------------------------

describe('buildStarfield', () => {
    it('returns a THREE.Points instance', () => {
        const sf = makeStarfieldStub(10);
        expect(buildStarfield(sf)).toBeInstanceOf(THREE.Points);
    });

    it('geometry has exactly numberOfStars points', () => {
        const n  = 137;
        const sf = makeStarfieldStub(n);
        const pts = buildStarfield(sf);
        const posAttr = pts.geometry.getAttribute('position');
        expect(posAttr.count).toBe(n);
    });

    it('position buffer packs star x/y/z in order (remapped to Y-up)', () => {
        const sf  = makeStarfieldStub(5);
        const pts = buildStarfield(sf);
        const posAttr = pts.geometry.getAttribute('position');

        for (let i = 0; i < 5; i++) {
            // Stars are normalized and scaled to STAR_RADIUS — check direction not magnitude
            const px = posAttr.getX(i), py = posAttr.getY(i), pz = posAttr.getZ(i);
            const len = Math.sqrt(px*px + py*py + pz*pz);
            expect(len).toBeGreaterThan(0);
            // game (x, y, z) → THREE (x, z, y) after normalization: ratios should hold
            // x/z in THREE = game_x/game_z (after normalization)
            const sx = sf.star[i].x, sy = sf.star[i].y, sz = sf.star[i].z;
            const slen = Math.sqrt(sx*sx + sy*sy + sz*sz);
            if (slen > 0) {
                expect(px / len).toBeCloseTo(sx / slen, 4);  // THREE x = normalized game x
                expect(py / len).toBeCloseTo(sz / slen, 4);  // THREE y = normalized game z
                expect(pz / len).toBeCloseTo(sy / slen, 4);  // THREE z = normalized game y
            }
        }
    });

    it('has a color attribute (for twinkling)', () => {
        const pts = buildStarfield(makeStarfieldStub(10));
        expect(pts.geometry.getAttribute('color')).toBeTruthy();
    });

    it('PointsMaterial.sizeAttenuation is false', () => {
        const pts = buildStarfield(makeStarfieldStub(1));
        expect(pts.material.sizeAttenuation).toBe(false);
    });

    it('PointsMaterial.color is white (0xffffff)', () => {
        const pts = buildStarfield(makeStarfieldStub(1));
        // THREE.Color stores r/g/b in [0,1]; white = {r:1, g:1, b:1}
        expect(pts.material.color.r).toBeCloseTo(1, 5);
        expect(pts.material.color.g).toBeCloseTo(1, 5);
        expect(pts.material.color.b).toBeCloseTo(1, 5);
    });

    it('works with 0 stars (empty starfield)', () => {
        const pts     = buildStarfield(makeStarfieldStub(0));
        const posAttr = pts.geometry.getAttribute('position');
        expect(posAttr.count).toBe(0);
    });

    it('works with a large count (15000 stars)', () => {
        const sf  = makeStarfieldStub(15000);
        const pts = buildStarfield(sf);
        expect(pts.geometry.getAttribute('position').count).toBe(15000);
    });
});

// ---------------------------------------------------------------------------
// Starfield constructor bug regression tests
// (bug: old loop `i < starCount/50|0` left the last starCount%50 entries null)
// ---------------------------------------------------------------------------

describe('Starfield — all stars initialized (loop bug regression)', () => {
    it('every star[] entry is non-null for an exact multiple of 50', () => {
        const sf = new Starfield(100);
        for (let i = 0; i < sf.numberOfStars; i++) {
            expect(sf.star[i]).not.toBeNull();
        }
    });

    it('every star[] entry is non-null for a count that is NOT a multiple of 50', () => {
        // Old bug: Starfield(75) would initialize only star[0..49], leaving star[50..74] = null
        const sf = new Starfield(75);
        for (let i = 0; i < sf.numberOfStars; i++) {
            expect(sf.star[i]).not.toBeNull();
        }
    });

    it('every star[] entry is non-null for a count < 50', () => {
        // Old bug: Starfield(30) → loop ran 0 times → all 30 entries remained null
        const sf = new Starfield(30);
        for (let i = 0; i < sf.numberOfStars; i++) {
            expect(sf.star[i]).not.toBeNull();
        }
    });

    it('twinkle[] has the correct length', () => {
        const n  = 83;
        const sf = new Starfield(n);
        expect(sf.twinkle.length).toBe(n);
    });

    it('star[] has the correct length', () => {
        const n  = 150;
        const sf = new Starfield(n);
        expect(sf.star.length).toBe(n);
    });
});
