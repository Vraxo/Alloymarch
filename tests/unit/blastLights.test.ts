import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { BlastLightPool } from "../../src/battle/render3d/blastLights";

/**
 * The pool exists because a light that appears and vanishes recompiles every
 * lit shader in the scene: three.js bakes `NUM_POINT_LIGHTS` into each one.
 * Two scouts killing each other is the first explosion of a match, so the
 * whole battlefield rebuilt its shaders exactly then, and a phone dropped
 * about a second of frames. These assertions hold the pool to the only
 * property that matters — the light count never changes.
 */

describe("blast light pool", () => {
  it("puts every light in the scene up front and dark", () => {
    const pool = new BlastLightPool(3);
    const lights = pool.group.children.filter((child) => child instanceof THREE.PointLight);
    expect(lights).toHaveLength(3);
    expect(pool.count).toBe(3);
    for (const light of lights) {
      expect((light as THREE.PointLight).intensity).toBe(0);
      // Hidden lights are skipped by the renderer, which changes the count just
      // as surely as removing them does.
      expect(light.visible).toBe(true);
    }
  });

  it("hands out lights without ever growing the scene graph", () => {
    const pool = new BlastLightPool(3);
    const before = pool.group.children.length;
    for (let index = 0; index < 50; index += 1) {
      const light = pool.acquire(index * 10, index * 7, 20);
      expect(pool.group.children).toContain(light);
      pool.release(light);
    }
    expect(pool.group.children).toHaveLength(before);
    expect(pool.count).toBe(3);
  });

  it("recycles the oldest light when more blasts are live than it holds", () => {
    const pool = new BlastLightPool(2);
    const first = pool.acquire(0, 0, 20);
    const second = pool.acquire(10, 10, 20);
    const third = pool.acquire(20, 20, 20);
    expect(second).not.toBe(first);
    expect(third).toBe(first);
  });

  it("places the flash on the blast and sizes its falloff from the radius", () => {
    const pool = new BlastLightPool(1);
    const light = pool.acquire(420, 260, 30);
    // y is height: the flash sits a little above the ground plane.
    expect(light.position.x).toBe(420);
    expect(light.position.y).toBeCloseTo(12);
    expect(light.position.z).toBe(260);
    expect(light.distance).toBe(210);
    expect(light.intensity).toBeGreaterThan(0);
  });

  it("dims a released light without detaching or hiding it", () => {
    const pool = new BlastLightPool(2);
    const light = pool.acquire(100, 100, 20);
    pool.release(light);
    expect(light.intensity).toBe(0);
    expect(pool.group.children).toContain(light);
    expect(light.visible).toBe(true);
    // Releasing nothing is what a non-blast effect does on teardown.
    expect(() => pool.release(null)).not.toThrow();
  });

  it("turns everything off for a new match", () => {
    const pool = new BlastLightPool(2);
    pool.acquire(1, 1, 20);
    pool.acquire(2, 2, 20);
    pool.clear();
    for (const child of pool.group.children) {
      expect((child as THREE.PointLight).intensity).toBe(0);
    }
  });
});
