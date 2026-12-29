import { describe, expect, it } from "vitest";
import {
  angleBetween,
  angleDelta,
  approach,
  clamp,
  clamp01,
  clampByte,
  damp,
  directionOf,
  distance,
  distanceSquared,
  lerp,
  lerpAngle,
  remap,
  spreadAngle,
  TAU,
  wrapAngle
} from "../../src/engine/math";

/**
 * The engine's math primitives.
 *
 * These functions now decide how a hull turns in the simulation and how a turret
 * eases toward its target on screen, so the edge cases are worth pinning: the
 * wrap, the inclusive bounds, and the frame-rate-independent smoothing that
 * replaced four hand-written `1 - Math.exp(...)` calls.
 */

describe("clamp", () => {
  it("holds both bounds inclusively", () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-4, 0, 10)).toBe(0);
    expect(clamp(42, 0, 10)).toBe(10);
    expect(clamp(0, 0, 1)).toBe(0);
    expect(clamp(1, 0, 1)).toBe(1);
  });

  it("is stable when min exceeds max, so a bad range cannot invert a value", () => {
    expect(clamp(7, 10, 2)).toBe(2);
  });

  it("passes non-finite input through untouched rather than hiding it", () => {
    expect(Number.isNaN(clamp(NaN, 0, 1))).toBe(true);
  });

  it("clamps ratios to [0,1] and pixels to whole [0,255]", () => {
    expect(clamp01(-0.2)).toBe(0);
    expect(clamp01(1.4)).toBe(1);
    expect(clamp01(0.25)).toBe(0.25);
    expect(clampByte(255.6)).toBe(255);
    expect(clampByte(-3)).toBe(0);
    expect(clampByte(127.4)).toBe(127);
  });
});

describe("interpolation", () => {
  it("lerps between two values", () => {
    expect(lerp(10, 20, 0)).toBe(10);
    expect(lerp(10, 20, 1)).toBe(20);
    expect(lerp(10, 20, 0.5)).toBe(15);
  });

  it("remaps a value across ranges and reports where it landed", () => {
    expect(remap(5, 0, 10, 100, 200)).toBe(150);
    // Outside the source range the ratio saturates: a health of -30 reads as 0%.
    expect(remap(-5, 0, 10, 100, 200)).toBe(100);
    expect(remap(30, 0, 10, 100, 200)).toBe(200);
  });

  it("treats an empty source range as fully past the end", () => {
    expect(remap(5, 5, 5, 100, 200)).toBe(100);
  });

  it("approaches a target without overshooting", () => {
    expect(approach(0, 10, 3)).toBe(3);
    expect(approach(9, 10, 3)).toBe(10);
    expect(approach(0, -10, 3)).toBe(-3);
    expect(approach(-9, -10, 3)).toBe(-10);
    expect(approach(5, 5, 3)).toBe(5);
  });
});

describe("damp", () => {
  it("never reaches 1 for a finite frame and never goes negative", () => {
    expect(damp(0, 12)).toBe(0);
    expect(damp(1 / 60, 12)).toBeGreaterThan(0);
    expect(damp(1 / 60, 12)).toBeLessThan(1);
    expect(damp(-1, 12)).toBeLessThan(0); // a negative delta is a caller bug, not a clamp
  });

  it("converges at the same wall-clock rate however it is sliced", () => {
    // 1/3 s of smoothing at 30 Hz vs 240 Hz should agree to well under a pixel.
    const coarse = (1 - damp(1 / 30, 8)) ** 10;
    const fine = (1 - damp(1 / 240, 8)) ** 80;
    expect(Math.abs(coarse - fine)).toBeLessThan(1e-3);
  });
});

describe("angles", () => {
  it("wraps into [-PI, PI] from either direction", () => {
    expect(wrapAngle(0)).toBe(0);
    expect(wrapAngle(Math.PI)).toBe(Math.PI);
    expect(wrapAngle(-Math.PI)).toBe(-Math.PI);
    expect(wrapAngle(TAU)).toBeCloseTo(0, 10);
    expect(wrapAngle(TAU + 1)).toBeCloseTo(1, 10);
    expect(wrapAngle(-(TAU + 1))).toBeCloseTo(-1, 10);
    expect(wrapAngle(100 * Math.PI + 0.5)).toBeCloseTo(0.5, 6);
  });

  it("always returns a value the steering code can trust", () => {
    for (const raw of [-900, -7.5, -0.001, 0, 0.001, 3.1, 6.29, 720]) {
      const wrapped = wrapAngle(raw);
      expect(wrapped).toBeLessThanOrEqual(Math.PI);
      expect(wrapped).toBeGreaterThanOrEqual(-Math.PI);
    }
  });

  it("takes the short way round between two bearings", () => {
    // Almost a full turn the wrong way: the answer is the small negative gap.
    expect(angleDelta(0.1, -0.1)).toBeCloseTo(-0.2, 10);
    // -3.0 to 3.0 looks like +6.0 radians, which is 0.283 short of a full turn.
    expect(angleDelta(-3.0, 3.0)).toBeCloseTo(-0.283, 3);
    expect(Math.abs(angleDelta(-3.0, 3.0))).toBeLessThan(Math.PI);
  });

  it("interpolates across the seam without spinning through 180 degrees", () => {
    // Two bearings straddling the wrap point. The short path between them passes
    // *through* PI, so the midpoint is the seam itself — a version that
    // subtracted naively would travel the long way round via 0.
    const from = Math.PI - 0.1;
    const to = -Math.PI + 0.1;
    const half = lerpAngle(from, to, 0.5);
    expect(Math.abs(half)).toBeGreaterThan(3.0);
    expect(Math.abs(half)).toBeLessThanOrEqual(Math.PI + 1e-9);
    // Equivalently: it moved by a tenth of a radian, not by three.
    expect(Math.abs(angleDelta(from, half))).toBeCloseTo(0.1, 6);
  });

  it("snaps to the target once the remaining turn is negligible", () => {
    // Exponential smoothing never arrives; the renderer must be able to stop
    // recomputing a quaternion for a turret that is effectively aimed.
    expect(lerpAngle(1, 1 + 1e-9, 0.1)).toBe(1 + 1e-9);
  });

  it("bears toward a point in world space", () => {
    expect(angleBetween({ x: 0, y: 0 }, { x: 1, y: 0 })).toBe(0);
    expect(angleBetween({ x: 0, y: 0 }, { x: 0, y: 1 })).toBeCloseTo(Math.PI / 2, 10);
    expect(angleBetween({ x: 4, y: 4 }, { x: 4, y: 1 })).toBeCloseTo(-Math.PI / 2, 10);
  });
});

describe("vectors", () => {
  it("measures gaps, with a squared form for comparisons", () => {
    expect(distance({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
    expect(distanceSquared({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(25);
    expect(distanceSquared({ x: 1, y: 1 }, { x: 1, y: 1 })).toBe(0);
  });

  it("spreads bearings evenly around a ring", () => {
    expect(spreadAngle(0, 4)).toBe(0);
    expect(spreadAngle(1, 4)).toBeCloseTo(Math.PI / 2, 10);
    expect(spreadAngle(2, 4)).toBeCloseTo(Math.PI, 10);
    expect(spreadAngle(3, 4)).toBeCloseTo(1.5 * Math.PI, 10);
    // A zero- or negative-sized ring would divide to Infinity and put NaN into
    // a unit position, so it degenerates to the offset instead.
    expect(spreadAngle(2, 0, 0.5)).toBe(0.5);
    expect(spreadAngle(2, -3, 0.5)).toBe(0.5);
  });

  it("turns a bearing into a unit vector", () => {
    const east = directionOf(0);
    expect(east.x).toBeCloseTo(1, 10);
    expect(east.y).toBeCloseTo(0, 10);
    for (const angle of [0, 0.7, 2.4, -1.1, 5.9]) {
      const { x, y } = directionOf(angle);
      expect(Math.hypot(x, y)).toBeCloseTo(1, 10);
    }
  });
});
