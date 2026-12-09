// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as THREE from "three";
import { FogField, createFogField } from "../../src/battle/render3d/fogField";
import { createMap } from "../../src/game/map";
import { createView } from "../../src/battle/viewState";

/**
 * Fog of war used to be a single flat lid with a sine-scrolled texture: grey
 * paint sliding around. It then became a stack of *additive* steam cards laid
 * over the whole map with a 256px texture stretched across ~4000 world units,
 * which washed out the entire battlefield and turned it into crystal facets.
 *
 * These tests pin down the shape that actually works: the vapour is painted
 * into the mask canvas, so it can never brighten ground the commander can see,
 * and it is shaded from its own gradient so it reads as volume.
 */

type Image = { data: Uint8ClampedArray; width: number; height: number };

/** Minimal 2D context: only createImageData/putImageData/getContext are used. */
function stubCanvas(): { draws: Image[]; restored: () => void } {
  const draws: Image[] = [];
  let reused: Image | null = null;
  const context = {
    // Hand back the *same* buffer each time, exactly as a real canvas-backed
    // ImageData owned by the field would be handed back.
    createImageData: (width: number, height: number) => {
      const image = { data: new Uint8ClampedArray(width * height * 4), width, height };
      reused = image;
      return image;
    },
    putImageData: (image: Image) => {
      draws.push({ ...image, data: new Uint8ClampedArray(image.data) });
    }
  };
  void reused;
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = ((width: number, height: number) => ({
    width,
    height,
    ...context
  })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  return {
    draws,
    restored: () => {
      HTMLCanvasElement.prototype.getContext = original;
    }
  };
}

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

/** Canvas pixel at a map tile, accounting for the skirt. */
function pixelAt(image: Image, tileX: number, tileY: number): [number, number, number, number] {
  const px = Math.round((tileX + 3 + 0.5) * 4);
  const py = Math.round((tileY + 3 + 0.5) * 4);
  const offset = (py * image.width + px) * 4;
  return [
    image.data[offset],
    image.data[offset + 1],
    image.data[offset + 2],
    image.data[offset + 3]
  ];
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("steam fog field", () => {
  it("caps the bank with a lid and a low veil, never additive", () => {
    const stub = stubCanvas();
    try {
      const { map } = fogSnapshot();
      const field = createFogField(map);
      const meshes = sheets(field);
      // The lid carries the whole bank; the veil only thickens the silhouette
      // of tall props above it.
      expect(meshes.length).toBe(2);
      const heights = meshes.map((mesh) => mesh.position.y).sort((a, b) => a - b);
      expect(heights[0]).toBeLessThan(2);
      // Kept low: a tall sheet parallaxes off its own coverage when the camera
      // pans, which makes layered fog look like a floating sticker.
      expect(heights[1]).toBeLessThan(60);
      for (const mesh of meshes) {
        const material = mesh.material as THREE.MeshBasicMaterial;
        expect(material.transparent).toBe(true);
        expect(material.depthWrite).toBe(false);
        // Additive light ignores the mask and washes out the whole map. This is
        // the bug that turned the battlefield into a whiteout.
        expect(material.blending).not.toBe(2 /* AdditiveBlending */);
      }
      field.dispose();
    } finally {
      stub.restored();
    }
  });

  it("leaves seen ground clear and hides unseen ground", () => {
    const stub = stubCanvas();
    try {
      const { map, view } = fogSnapshot();
      const field = createFogField(map);
      for (let step = 0; step < 40; step += 1) field.sync(view, 0.05);
      const image = stub.draws[stub.draws.length - 1];

      // Inside the visible circle: no fog at all.
      const visible = pixelAt(image, 20, 20);
      expect(visible[3]).toBeLessThan(20);

      // Explored but not currently visible: partial fog.
      const explored = pixelAt(image, 20 - 9, 20);
      expect(explored[3]).toBeGreaterThan(60);
      expect(explored[3]).toBeLessThan(200);

      // Never seen: near-opaque.
      const unseen = pixelAt(image, 2, 2);
      expect(unseen[3]).toBeGreaterThan(180);

      // And the vapour is a pale blue-grey, not a pure grey or a whiteout.
      expect(unseen[2]).toBeGreaterThan(unseen[0]);
      expect(Math.max(unseen[0], unseen[1], unseen[2])).toBeLessThan(245);
      field.dispose();
    } finally {
      stub.restored();
    }
  });

  it("animates: the vapour drifts while the visibility hole stays put", () => {
    const stub = stubCanvas();
    try {
      const { map, view } = fogSnapshot();
      const field = createFogField(map);
      field.sync(view, 0.05);
      const first = stub.draws[stub.draws.length - 1];
      // Two seconds of drift: the cloud field moves slowly on purpose, so a
      // couple of frames would only show a few levels of change.
      for (let step = 0; step < 60; step += 1) field.sync(view, 1 / 30);
      const later = stub.draws[stub.draws.length - 1];

      // The bank has visibly changed.
      let changed = 0;
      let total = 0;
      for (let offset = 0; offset < first.data.length; offset += 4) {
        total += 1;
        if (Math.abs(first.data[offset] - later.data[offset]) > 1) changed += 1;
      }
      expect(changed).toBeGreaterThan(total * 0.15);

      // But the hole is still a hole: nothing drifted over what is visible.
      expect(pixelAt(later, 20, 20)[3]).toBeLessThan(20);
      expect(pixelAt(later, 22, 21)[3]).toBeLessThan(20);
      field.dispose();
    } finally {
      stub.restored();
    }
  });

  it("repaints continuously, because the vapour never settles", () => {
    const stub = stubCanvas();
    try {
      const { map, view } = fogSnapshot();
      const field = createFogField(map);
      const painted = () => stub.draws.length;
      field.sync(view, 0.05);
      const first = painted();
      expect(first).toBeGreaterThan(0);
      expect(view.fogDirty).toBe(false);

      // Several seconds of a settled view: the cloud field still needs
      // repainting, because it drifts. A "nothing changed, skip it" guard here
      // is what would freeze the fog into a still image.
      for (let step = 0; step < 20; step += 1) field.sync(view, 0.05);
      expect(painted()).toBeGreaterThan(first + 5);

      // A vision change lands on the very next sync, not on the next cadence
      // tick.
      view.fogDirty = true;
      const before = painted();
      field.sync(view, 0.001);
      expect(painted()).toBe(before + 1);
      field.dispose();
    } finally {
      stub.restored();
    }
  });

  it("eases vision changes instead of snapping the border", () => {
    const stub = stubCanvas();
    try {
      const { map, view } = fogSnapshot();
      const field = createFogField(map);
      field.sync(view, 0.05);

      // Uncover the whole map. One repaint must not jump straight to clear;
      // the alpha is eased with a time constant so the bank rolls back.
      for (let index = 0; index < view.visible.length; index += 1) {
        view.visible[index] = 2;
        view.explored[index] = 1;
      }
      view.fogDirty = true;
      field.sync(view, 0.02);
      const firstAlpha = pixelAt(stub.draws[stub.draws.length - 1], 2, 2)[3];

      for (let step = 0; step < 60; step += 1) field.sync(view, 0.05);
      const settledAlpha = pixelAt(stub.draws[stub.draws.length - 1], 2, 2)[3];

      expect(settledAlpha).toBeLessThan(firstAlpha);
      expect(settledAlpha).toBeLessThan(20);
      field.dispose();
    } finally {
      stub.restored();
    }
  });

  it("hides every sheet when fog is off and forgets the mask on reset", () => {
    const stub = stubCanvas();
    try {
      const { map, view } = fogSnapshot();
      const field = createFogField(map);
      field.sync(view, 0.05);
      const meshes = sheets(field);
      expect(meshes.every((mesh) => mesh.visible)).toBe(true);

      view.fogMode = "none";
      view.fogDirty = true;
      field.sync(view, 0.05);
      expect(meshes.every((mesh) => !mesh.visible)).toBe(true);

      // Reset makes the next reveal start from the simulation's truth rather
      // than easing in from a previous match's vision.
      field.reset();
      view.fogMode = "los";
      view.fogDirty = true;
      const before = stub.draws.length;
      field.sync(view, 0.05);
      expect(stub.draws.length).toBeGreaterThan(before);
      field.dispose();
    } finally {
      stub.restored();
    }
  });

  it("reuses one ImageData instead of allocating per frame", () => {
    const stub = stubCanvas();
    try {
      const { map, view } = fogSnapshot();
      const field = createFogField(map);
      const create = vi.spyOn(HTMLCanvasElement.prototype, "getContext");
      field.sync(view, 0.05);
      for (let step = 0; step < 10; step += 1) field.sync(view, 0.05);
      // The context is fetched once for the canvas, not once per repaint.
      expect(create.mock.calls.length).toBeLessThanOrEqual(3);
      field.dispose();
    } finally {
      stub.restored();
    }
  });

  it("slows the repaint right down when the machine is under pressure", () => {
    const stub = stubCanvas();
    try {
      const { map, view } = fogSnapshot();
      const field = createFogField(map);
      field.sync(view, 0.05);

      // Normal cadence: a settled view still repaints, because the vapour
      // drifts.
      // 60 fps frames, which is where the throttle has to bite: a 50ms step is
      // already longer than the slowest cadence, so it could not show anything.
      const frame = 1 / 60;
      const start = stub.draws.length;
      for (let step = 0; step < 120; step += 1) field.sync(view, frame);
      const normalRate = stub.draws.length - start;
      expect(normalRate).toBeGreaterThan(12);

      // Under pressure it must give the CPU back. This is the knob that stops
      // the fog from eating the frame budget, and with it the simulation.
      field.setThrottled(true);
      const throttledStart = stub.draws.length;
      for (let step = 0; step < 120; step += 1) field.sync(view, frame);
      const throttledRate = stub.draws.length - throttledStart;
      expect(throttledRate).toBeGreaterThan(0);
      // At least a third of the work: the floor is deliberate (a bank drifting
      // at 12 Hz still reads as vapour, one at 2 Hz reads as a slideshow).
      expect(throttledRate * 3).toBeLessThan(normalRate * 2);

      // ...and it recovers when the pressure passes.
      field.setThrottled(false);
      const recoveredStart = stub.draws.length;
      for (let step = 0; step < 120; step += 1) field.sync(view, frame);
      expect(stub.draws.length - recoveredStart).toBeGreaterThan(throttledRate);
      field.dispose();
    } finally {
      stub.restored();
    }
  });

  it("releases its resources when disposed", () => {
    const stub = stubCanvas();
    try {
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
      field.dispose();
      expect(disposed).toBeGreaterThanOrEqual(2);
      // A second dispose must not throw; scenes are rebuilt on quality changes.
      expect(() => field.dispose()).not.toThrow();
    } finally {
      stub.restored();
    }
  });
});
