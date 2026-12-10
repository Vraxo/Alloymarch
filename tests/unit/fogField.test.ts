// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { createFogField, type FogField } from "../../src/battle/render3d/fogField";
import { createMap } from "../../src/game/map";
import { createView } from "../../src/battle/viewState";

/**
 * Fog of war history, in order: a flat lid with a sine-scrolled texture (grey
 * paint sliding around); a stack of *additive* steam cards (washed the whole
 * battlefield out); a CPU-painted canvas at four pixels per tile, which read as
 * a jagged pixel-art sprite sheet because one texel covered ~16 world units.
 *
 * It is now a shader: the mask is a small data texture that only changes when
 * vision does, and the vapour is evaluated per pixel at display resolution.
 * These tests pin the guarantees that survived every rewrite — seen ground
 * stays clear, hidden ground is hidden, the fog is dark rather than a whiteout,
 * and the drift never stops — plus the properties of the new implementation
 * (full-resolution detail, no per-frame canvas work).
 */

function fogSnapshot() {
  const map = createMap(20261205, "dust-basin");
  const view = createView(map, 0, 0);
  // Everything unseen, plus a small patch the viewer can see and a ring of
  // explored-but-not-visible ground around it.
  view.visible.fill(0);
  view.explored.fill(0);
  for (let y = 0; y < map.height; y += 1) {
    for (let x = 0; x < map.width; x += 1) {
      const distance = Math.hypot(x - 20, y - 20);
      if (distance < 6) {
        view.visible[y * map.width + x] = 2;
        view.explored[y * map.width + x] = 1;
      } else if (distance < 11) {
        view.explored[y * map.width + x] = 1;
      }
    }
  }
  view.fogDirty = true;
  return { map, view };
}

function sheets(field: FogField): THREE.Mesh[] {
  const found: THREE.Mesh[] = [];
  field.object.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) found.push(child as THREE.Mesh);
  });
  return found;
}

function materialOf(field: FogField, index = 0): THREE.ShaderMaterial {
  return sheets(field)[index].material as THREE.ShaderMaterial;
}

/** The eased fog-coverage mask the shader multiplies its drift by. */
function maskAt(field: FogField, map: { width: number }, tileX: number, tileY: number): number {
  const texture = materialOf(field).uniforms.uMask.value as THREE.DataTexture;
  const data = texture.image.data as Uint8Array;
  return data[(tileY * map.width + tileX) * 4];
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("cloud fog field", () => {
  it("caps the bank with a lid and a low veil, never additive", () => {
    const { map } = fogSnapshot();
    const field = createFogField(map);
    const meshes = sheets(field);
    // The lid carries the whole bank; the veil only thickens the silhouette of
    // tall props above it.
    expect(meshes.length).toBe(2);
    const heights = meshes.map((mesh) => mesh.position.y).sort((a, b) => a - b);
    expect(heights[0]).toBeLessThan(2);
    // Kept low: a tall sheet parallaxes off its own coverage when the camera
    // pans, which makes layered fog look like a floating sticker.
    expect(heights[1]).toBeLessThan(60);
    for (const mesh of meshes) {
      const material = mesh.material as THREE.ShaderMaterial;
      expect(material.transparent).toBe(true);
      expect(material.depthWrite).toBe(false);
      // Additive light ignores the mask and washes out the whole map. This is
      // the bug that turned the battlefield into a whiteout.
      expect(material.blending).not.toBe(2 /* AdditiveBlending */);
      // The fragment shader is where the vapour lives now.
      expect(material.fragmentShader).toContain("uMask");
    }
    field.dispose();
  });

  it("leaves seen ground clear and hides unseen ground", () => {
    const { map, view } = fogSnapshot();
    const field = createFogField(map);
    for (let step = 0; step < 40; step += 1) field.sync(view, 0.05);

    // Inside the visible circle: no fog at all, so the shader's own drift can
    // never cover what the commander can see.
    expect(maskAt(field, map, 20, 20)).toBeLessThan(20);

    // Explored but not currently visible: partial coverage.
    expect(maskAt(field, map, 20 - 9, 20)).toBeGreaterThan(100);
    expect(maskAt(field, map, 20 - 9, 20)).toBeLessThan(200);

    // Never seen: near-opaque.
    expect(maskAt(field, map, 2, 2)).toBeGreaterThan(230);
    field.dispose();
  });

  it("keeps the cloud dark and cold rather than a whiteout", () => {
    const { map, view } = fogSnapshot();
    const field = createFogField(map);
    field.sync(view, 0.05);
    const uniforms = materialOf(field).uniforms;
    const trough = uniforms.uTrough.value as THREE.Color;
    const crest = uniforms.uCrest.value as THREE.Color;
    // Every channel stays well below mid-grey: this hides unexplored ground,
    // it is not weather being lit from inside.
    for (const colour of [trough, crest]) {
      expect(colour.r).toBeLessThan(0.4);
      expect(colour.g).toBeLessThan(0.4);
      expect(colour.b).toBeLessThan(0.45);
      // Cold: blue is the strongest channel.
      expect(colour.b).toBeGreaterThan(colour.r);
    }
    field.dispose();
  });

  it("drifts on the GPU, at display rate, without repainting anything", () => {
    const { map, view } = fogSnapshot();
    const field = createFogField(map);
    field.sync(view, 0.05);
    const uniforms = materialOf(field).uniforms;
    const drift = uniforms.uDrift.value as THREE.Vector2;
    const start = { x: drift.x, y: drift.y };

    // Ten frames.
    for (let step = 0; step < 10; step += 1) field.sync(view, 1 / 60);
    // The wind advanced on every one of those frames, not on the 30 Hz mask
    // cadence. This is the whole point of moving it to a shader: the bank
    // moves smoothly instead of stepping in visible frames.
    // Read through the live uniform: `uTime` is a primitive that is rewritten
    // every frame, so a captured value would be the starting sample.
    expect(drift.x).toBeGreaterThan(start.x);
    expect(drift.y).toBeLessThan(start.y);
    // `uTime` is a float rewritten in place every frame, so read it live.
    expect(uniforms.uTime.value as number).toBeGreaterThan(0.05);
    field.dispose();
  });

  it("uploads the mask on a cadence and immediately on a vision change", () => {
    const { map, view } = fogSnapshot();
    const field = createFogField(map);
    const texture = materialOf(field).uniforms.uMask.value as THREE.DataTexture;
    // `needsUpdate` resets itself once the renderer consumes it; there is no
    // renderer here, so count explicit touches instead.
    let uploads = 0;
    const spy = vi.spyOn(texture, "needsUpdate", "set").mockImplementation(() => {
      uploads += 1;
    });

    field.sync(view, 0.05);
    const first = uploads;
    expect(first).toBeGreaterThan(0);

    // Several seconds of a settled view: the silhouette still ticks over on its
    // cadence, because units move and vision changes even when the mask does.
    for (let step = 0; step < 20; step += 1) field.sync(view, 0.05);
    expect(uploads).toBeGreaterThan(first + 5);

    // A vision change lands on the very next sync, not on the next cadence
    // tick.
    view.fogDirty = true;
    const before = uploads;
    field.sync(view, 0.001);
    expect(uploads).toBe(before + 1);
    spy.mockRestore();
    field.dispose();
  });

  it("eases vision changes instead of snapping the border", () => {
    const { map, view } = fogSnapshot();
    const field = createFogField(map);
    field.sync(view, 0.05);

    // Uncover the whole map. One upload must not jump straight to clear; the
    // coverage is eased with a time constant so the bank rolls back.
    for (let index = 0; index < view.visible.length; index += 1) {
      view.visible[index] = 2;
      view.explored[index] = 1;
    }
    view.fogDirty = true;
    field.sync(view, 0.02);
    const firstAlpha = maskAt(field, map, 2, 2);

    for (let step = 0; step < 60; step += 1) field.sync(view, 0.05);
    const settledAlpha = maskAt(field, map, 2, 2);

    expect(settledAlpha).toBeLessThan(firstAlpha);
    expect(settledAlpha).toBeLessThan(20);
    field.dispose();
  });

  it("binds every uniform its shader declares", () => {
    // The cream of the drift was being thrown away: the shader samples `uCrest`
    // but the material supplied `uLight`, so the lit cloud colour was never
    // bound and the whole bank rendered as one flat dark sheet.
    const { map } = fogSnapshot();
    const field = createFogField(map);
    for (const mesh of sheets(field)) {
      const material = mesh.material as THREE.ShaderMaterial;
      const declared = [...material.fragmentShader.matchAll(/uniform\s+\w+\s+(\w+)\s*;/g)].map(
        (match) => match[1]
      );
      expect(declared.length).toBeGreaterThan(5);
      for (const name of declared) {
        expect(Object.keys(material.uniforms)).toContain(name);
      }
    }
    field.dispose();
  });

  it("keeps the bank visibly moving: structure, and change over time", () => {
    // A CPU port of the fragment shader's density path, so "more animated" is a
    // measured property rather than an eyeballed one. (There is no GLSL
    // compiler or headless browser in this sandbox.)
    const hash = (x: number, y: number) => {
      let px = (x * 123.34) % 1;
      let py = (y * 456.21) % 1;
      if (px < 0) px += 1;
      if (py < 0) py += 1;
      const d = px * (px + 45.32) + py * (py + 45.32);
      px += d;
      py += d;
      let v = (px * py) % 1;
      if (v < 0) v += 1;
      return v;
    };
    const noise = (x: number, y: number) => {
      const ix = Math.floor(x);
      const iy = Math.floor(y);
      const fx = x - ix;
      const fy = y - iy;
      const ux = fx * fx * (3 - 2 * fx);
      const uy = fy * fy * (3 - 2 * fy);
      const a = hash(ix, iy);
      const b = hash(ix + 1, iy);
      const c = hash(ix, iy + 1);
      const d = hash(ix + 1, iy + 1);
      const top = a + (b - a) * ux;
      const bottom = c + (d - c) * ux;
      return top + (bottom - top) * uy;
    };
    const fbm = (x: number, y: number) => {
      let total = 0;
      let amplitude = 0.5;
      let px = x;
      let py = y;
      for (let octave = 0; octave < 4; octave += 1) {
        total += noise(px, py) * amplitude;
        px = px * 2.03 + 17.1;
        py = py * 2.03 + 17.1;
        amplitude *= 0.5;
      }
      return total;
    };

    /** Fragment-shader density at a tile coordinate, for a given time/drift. */
    const densityAt = (tileX: number, tileY: number, time: number, driftX: number, driftY: number) => {
      let windX = tileX * 0.22 + driftX;
      let windY = tileY * 0.22 + driftY;
      const shear = Math.sin(time * 0.11) * 0.22;
      const cs = Math.cos(shear);
      const sn = Math.sin(shear);
      const rotatedX = cs * windX - sn * windY;
      const rotatedY = sn * windX + cs * windY;
      windX = rotatedX;
      windY = rotatedY;
      const warp = fbm(windX * 0.55 + time * 0.021, windY * 0.55 - time * 0.015);
      const breath = 1 + Math.sin(time * 0.37 + warp * 6.2831) * 0.13;
      const surfaceX = windX + (warp - 0.5) * 0.9 * breath;
      const surfaceY = windY + (warp - 0.5) * 0.9 * breath;
      const body = fbm(surfaceX * 1.35, surfaceY * 1.35);
      const crest = 1 - Math.abs(fbm(surfaceX * 2.6 - 4.7, surfaceY * 2.6 - 4.7) * 2 - 1);
      return body * 0.62 + crest * 0.38;
    };

    const sample = (time: number, driftX: number, driftY: number) => {
      const values: number[] = [];
      for (let y = 0; y < 40; y += 1) {
        for (let x = 0; x < 40; x += 1) values.push(densityAt(x, y, time, driftX, driftY));
      }
      return values;
    };

    const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
    const deviation = (values: number[]) => {
      const average = mean(values);
      return Math.sqrt(values.reduce((sum, value) => sum + (value - average) ** 2, 0) / values.length);
    };

    const first = sample(0, 0, 0);
    // Real cloud structure, not a flat wash or a uniform grey.
    expect(deviation(first)).toBeGreaterThan(0.04);

    // Three seconds later the bank has moved on: the field must differ
    // materially, and keep differing, rather than sitting still.
    const second = sample(3, 3 * 0.068, 0);
    const difference = first.reduce((sum, value, index) => sum + Math.abs(value - second[index]), 0) / first.length;
    expect(difference).toBeGreaterThan(0.01);

    // And it is still not a still frame after a long stretch of match time.
    const third = sample(30, 30 * 0.068, 0);
    const later = second.reduce((sum, value, index) => sum + Math.abs(value - third[index]), 0) / second.length;
    expect(later).toBeGreaterThan(0.01);
  });

  it("hides every sheet when fog is off and forgets the mask on reset", () => {
    const { map, view } = fogSnapshot();
    const field = createFogField(map);
    field.sync(view, 0.05);
    const meshes = sheets(field);
    expect(meshes.every((mesh) => mesh.visible)).toBe(true);

    view.fogMode = "none";
    view.fogDirty = true;
    field.sync(view, 0.05);
    expect(meshes.every((mesh) => !mesh.visible)).toBe(true);

    // Reset makes the next reveal start from the simulation's truth rather than
    // easing in from a previous match's vision.
    field.reset();
    view.fogMode = "los";
    view.visible.fill(2);
    view.explored.fill(1);
    field.sync(view, 0.05);
    expect(maskAt(field, map, 2, 2)).toBe(0);
    field.dispose();
  });

  it("does no per-frame canvas work at all", () => {
    // The old implementation allocated a 372x300 ImageData per repaint (later
    // cached) and walked it pixel by pixel, which was the single most expensive
    // thing in the frame. There is no 2D context left to call.
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext");
    const { map, view } = fogSnapshot();
    const field = createFogField(map);
    for (let step = 0; step < 60; step += 1) field.sync(view, 1 / 60);
    expect(getContext).not.toHaveBeenCalled();
    field.dispose();
  });

  it("slows the mask cadence right down when the machine is under pressure", () => {
    const { map, view } = fogSnapshot();
    const field = createFogField(map);
    const texture = materialOf(field).uniforms.uMask.value as THREE.DataTexture;
    let uploads = 0;
    const spy = vi.spyOn(texture, "needsUpdate", "set").mockImplementation(() => {
      uploads += 1;
    });
    field.sync(view, 0.05);

    // 60 fps frames, which is where the throttle has to bite: a 50 ms step is
    // already longer than the slowest cadence, so it could not show anything.
    const frame = 1 / 60;
    const start = uploads;
    for (let step = 0; step < 120; step += 1) field.sync(view, frame);
    const normalRate = uploads - start;
    expect(normalRate).toBeGreaterThan(12);

    // Under pressure it must give the CPU back. The drift is unaffected, so a
    // throttled field still looks like moving cloud; only the silhouette lags.
    field.setThrottled(true);
    const throttledStart = uploads;
    for (let step = 0; step < 120; step += 1) field.sync(view, frame);
    const throttledRate = uploads - throttledStart;
    expect(throttledRate).toBeGreaterThan(0);
    expect(throttledRate * 3).toBeLessThan(normalRate * 2);

    // ...and it recovers when the pressure passes.
    field.setThrottled(false);
    const recoveredStart = uploads;
    for (let step = 0; step < 120; step += 1) field.sync(view, frame);
    expect(uploads - recoveredStart).toBeGreaterThan(throttledRate);
    spy.mockRestore();
    field.dispose();
  });

  it("releases its resources when disposed", () => {
    const { map } = fogSnapshot();
    const field = createFogField(map);
    let disposed = 0;
    field.object.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) return;
      const original = mesh.geometry.dispose.bind(mesh.geometry);
      mesh.geometry.dispose = () => {
        disposed += 1;
        original();
      };
    });
    const texture = materialOf(field).uniforms.uMask.value as THREE.DataTexture;
    const textureDispose = vi.spyOn(texture, "dispose");
    field.dispose();
    expect(disposed).toBeGreaterThanOrEqual(2);
    expect(textureDispose).toHaveBeenCalled();
    // A second dispose must not throw; scenes are rebuilt on quality changes.
    expect(() => field.dispose()).not.toThrow();
  });

  it("evaluates the vapour per pixel instead of per canvas texel", () => {
    // The regression: a canvas at four pixels per tile meant one texel per ~16
    // world units, so drifting detail was quantised into 16-unit blocks and read
    // as a pixel-art sprite sheet. The shader evaluates noise in world units, so
    // the detail scale is set by the noise frequency, not by any canvas size.
    const { map } = fogSnapshot();
    const field = createFogField(map);
    const shader = materialOf(field).fragmentShader;
    expect(shader).toContain("vWorld");
    expect(shader).toContain("vWorld.xz / uTile");
    // Four octaves of world-space noise, plus a ridged crest term.
    expect(shader.match(/noise\(/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(shader).toContain("1.0 - abs(");
    field.dispose();
  });
});
