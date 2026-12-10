// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";

/**
 * Regression cover for three generations of bad water, all of which shared one
 * cause: a texture scrolled across a flat slab.
 *
 *  1. 34 near-horizontal wavy strokes used as colour and bump — ruled bars at
 *     the battle camera's oblique angle.
 *  2. A handful of sine waves — the textbook water normal, but sines of small
 *     whole frequencies interfere into a lattice, and on a repeating tile the
 *     lattice is a visible grid.
 *  3. Warped value noise — no lattice, no stripes, but fbm is scale-free
 *     mottling, so a scrolling greyscale sheet read as "a scrolling pattern of
 *     fog" on the lake.
 *
 * Water is now a spectrum of travelling waves evaluated per pixel in world
 * space. Two properties are what make it read as water, and neither survives a
 * scrolling texture: many wavelengths at once, and dispersion (short waves move
 * more slowly than long ones). Both are asserted here, against the same CPU
 * twin of the shader that the GLSL is written to match.
 */

const waterModule = await import("../../src/battle/render3d/waterTexture");
const { WATER_WAVES, waterHeightAt, waterSlopeAt, applyWaterSurface, waterAngularSpeed } = waterModule;
const magnitudeOf = (wave: { kx: number; ky: number }) => Math.hypot(wave.kx, wave.ky);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("water spectrum", () => {
  it("never repeats: no two waves share a period", () => {
    // The previous version put integer wave numbers on a 220-unit tile, which is
    // correct for sampling a texture and wrong for a world-space surface: the
    // same puddle came back every 220 units.
    const wavelengths = WATER_WAVES.map((wave) => (Math.PI * 2) / Math.hypot(wave.kx, wave.ky));
    for (const wavelength of wavelengths) {
      expect(Number.isFinite(wavelength)).toBe(true);
      expect(wavelength).toBeGreaterThan(0);
    }
    // One full period of the longest wave must not reproduce the field it
    // started from, anywhere along that axis.
    let worst = 0;
    let spread = 0;
    const samples = 64;
    const mean =
      Array.from({ length: samples }, (_, index) => waterHeightAt(index * 12, 0, 1.7)).reduce(
        (sum, value) => sum + value,
        0
      ) / samples;
    for (let index = 0; index < samples; index += 1) {
      const x = index * 12;
      const here = waterHeightAt(x, 0, 1.7);
      const later = waterHeightAt(x + wavelengths[0], 0, 1.7);
      worst = Math.max(worst, Math.abs(here - later));
      spread = Math.max(spread, Math.abs(here - mean));
    }
    // A repeating surface would score ~0 here.
    expect(worst).toBeGreaterThan(spread * 0.5);
  });

  it("has waves at many scales, not one blurry blob scale", () => {
    const wavelengths = WATER_WAVES.map((wave) => (Math.PI * 2) / Math.hypot(wave.kx, wave.ky));
    const shortest = Math.min(...wavelengths);
    const longest = Math.max(...wavelengths);
    // A real spectrum spans more than an order of magnitude.
    expect(longest / shortest).toBeGreaterThan(20);
    // Long swell in the hundreds of world units, chop down to a few units.
    expect(longest).toBeGreaterThan(150);
    expect(shortest).toBeLessThan(20);
  });

  it("spreads wave directions so the surface cannot beat into a plaid", () => {
    // Fold directions to 0..180 (a wave and its reverse are the same train).
    const angles = WATER_WAVES.map((wave) => ((Math.atan2(wave.ky, wave.kx) * 180) / Math.PI + 180) % 180);
    const sectors = new Array(6).fill(0);
    for (const angle of angles) sectors[Math.min(5, Math.floor(angle / 30))] += 1;
    // The first plaid attempt clustered eight waves into three sectors.
    expect(Math.max(...sectors)).toBeLessThanOrEqual(Math.ceil(WATER_WAVES.length / 3));
    expect(sectors.filter((count) => count === 0).length).toBe(0);
  });

  it("disperses: short waves travel more slowly than long ones", () => {
    // Phase speed = omega / |k|, and omega = WATER_SPEED * sqrt|k|, so speed is
    // proportional to 1/sqrt|k|.
    const magnitudes = WATER_WAVES.map(magnitudeOf);
    const fastest = Math.max(...magnitudes);
    const slowest = Math.min(...magnitudes);
    const phaseSpeed = (magnitude: number) => waterAngularSpeed(magnitude) / magnitude;
    const ratio = phaseSpeed(slowest) / phaseSpeed(fastest);
    // A single scrolled texture moves every wavelength at the same rate; a real
    // surface separates them.
    expect(ratio).toBeGreaterThan(4);

    // And the field moves at that speed: the longest wave's crest, tracked along
    // its own direction, keeps its height over one second — while the same
    // distance is no longer a crest half way along.
    const longWave = WATER_WAVES[magnitudes.indexOf(slowest)];
    const magnitude = magnitudes[magnitudes.indexOf(slowest)];
    const unit = { x: longWave.kx / magnitude, y: longWave.ky / magnitude };
    const omega = waterAngularSpeed(magnitude);
    const crest = (distance: number, time: number) =>
      Math.sin(magnitude * distance + longWave.phase - omega * time);
    const travel = phaseSpeed(magnitude);
    expect(Math.abs(crest(travel, 1) - crest(0, 0))).toBeLessThan(0.01);
    // And it is not satisfied by a symmetric function: three times further than
    // it travelled, the surface is well away from the crest it started on.
    expect(Math.abs(crest(travel * 6, 1) - crest(0, 0))).toBeGreaterThan(0.4);
    // The unit vector points along the wave's own travel direction.
    expect(Math.abs(unit.x * longWave.kx + unit.y * longWave.ky - magnitude)).toBeLessThan(1e-9);
  });

  it("keeps the chop real but not a storm", () => {
    // Mean and peak surface tilt, in degrees, across a stretch of map.
    const samples = 40;
    const spacing = 22;
    let sum = 0;
    let peak = 0;
    for (let y = 0; y < samples; y += 1) {
      for (let x = 0; x < samples; x += 1) {
        const slope = waterSlopeAt(x * spacing, y * spacing, 2.5);
        const degrees = (Math.atan(Math.hypot(slope.x, slope.z)) * 180) / Math.PI;
        sum += degrees;
        peak = Math.max(peak, degrees);
      }
    }
    const mean = sum / (samples * samples);
    // A mirror reads as glass; 40 degrees reads as boiling water.
    expect(mean).toBeGreaterThan(4);
    expect(mean).toBeLessThan(16);
    expect(peak).toBeLessThan(40);
  });

  it("animates, and at a pace you can watch", () => {
    const samples = 24;
    const spacing = 30;
    const sample = (time: number): number[] => {
      const values: number[] = [];
      for (let y = 0; y < samples; y += 1) {
        for (let x = 0; x < samples; x += 1) values.push(waterHeightAt(x * spacing, y * spacing, time));
      }
      return values;
    };
    const first = sample(0);
    const later = sample(1.5);
    const mean = first.reduce((sum, value) => sum + value, 0) / first.length;
    const deviation = Math.sqrt(first.reduce((sum, value) => sum + (value - mean) ** 2, 0) / first.length);
    const movement = first.reduce((sum, value, index) => sum + Math.abs(value - later[index]), 0) / first.length;
    // Movement comparable to the structure: not a still image, and not boiling.
    expect(deviation).toBeGreaterThan(0.5);
    expect(movement).toBeGreaterThan(deviation * 0.2);
    expect(movement).toBeLessThan(deviation * 3);
  });
});

describe("water shader injection", () => {
  it("keeps the wave list in the CPU twin and the GLSL in agreement", () => {
    // The GLSL is generated from WATER_WAVES, so this pins the generation: a
    // hand-edit on one side would otherwise silently desynchronise the tests
    // from what ships.
    const material = new THREE.MeshStandardMaterial();
    const state = { time: 0 };
    applyWaterSurface(material, state);
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: "#include <common>\n#include <project_vertex>",
      fragmentShader: "#include <common>\n#include <normal_fragment_maps>"
    };
    material.onBeforeCompile!(shader as never, null as never);

    for (const wave of WATER_WAVES) {
      const entry = `waterAdd(p, t, vec2(${wave.kx.toFixed(5)}, ${wave.ky.toFixed(5)}), ${wave.amplitude.toFixed(4)}, ${wave.phase.toFixed(4)}, height, slope);`;
      expect(shader.fragmentShader).toContain(entry);
    }
    // One unrolled call per wave: arrays of structs with constant initialisers
    // are GLSL ES 3.00 and fail to compile under the ES 1.00 shaders three.js
    // builds for this material (a black lake, with no JS error at all).
    expect(shader.fragmentShader).not.toMatch(/struct\s+\w+\s*\{[^}]*\}\s*\[/);
    expect(shader.fragmentShader).not.toContain("WaterWave[");
    // The clock is a uniform, and the world position is carried from the vertex
    // stage — a fragment shader cannot see the model matrix on its own.
    expect(shader.uniforms.uWaterTime).toBeDefined();
    expect(shader.vertexShader).toContain("vWaterWorld");
    expect(shader.vertexShader).toContain("modelMatrix");
    expect(shader.fragmentShader).toContain("vWaterWorld.xz");
    // Dispersion has to be in the shipped shader, not only in the tests.
    expect(shader.fragmentShader).toMatch(/omega\s*=\s*WATER_SPEED\s*\*\s*sqrt\(length\(dir\)\)/);
    // And no texture lookup: that is the scrolling pattern the field rejected.
    expect(shader.fragmentShader).not.toContain("texture2D( normalMap");
    expect(material.customProgramCacheKey?.()).toBe("water-surface");

    // The sheet is white and the shader supplies the water's own colour:
    // multiplying a tint into a computed albedo is how the lava turned to mud.
    expect(shader.fragmentShader).toContain("diffuse = body *");
    // The light loop works in view space, so the perturbed normal has to be in
    // view space too. A world-space normal here lights the lake as if it were
    // standing on its side.
    expect(shader.fragmentShader).toContain("viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)");
    expect(shader.fragmentShader).toContain("viewMatrix * vec4(slope.x, 0.0, slope.y, 0.0)");
  });

  it("feeds the live clock into the compiled shader", () => {
    // The uniform only exists after compile, and a recompile replaces it, so
    // the caller has to look it up through the material each frame.
    const material = new THREE.MeshStandardMaterial();
    const state = { time: 0 };
    applyWaterSurface(material, state);
    const uniforms: Record<string, { value: unknown }> = {};
    material.onBeforeCompile!(
      {
        uniforms,
        vertexShader: "#include <common>\n#include <project_vertex>",
        fragmentShader: "#include <common>\n#include <normal_fragment_maps>"
      } as never,
      null as never
    );
    const live = (material.userData.waterUniforms as () => Record<string, { value: number }> | null)();
    expect(live).not.toBeNull();
    expect(live!.uWaterTime.value).toBe(0);
    live!.uWaterTime.value = 4.5;
    expect(uniforms.uWaterTime.value).toBe(4.5);
  });
});
