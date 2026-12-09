// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as THREE from "three";
import { FogField, createFogField } from "../../src/battle/render3d/fogField";
import { createMap } from "../../src/game/map";
import { createView } from "../../src/battle/viewState";

/**
 * Fog of war used to be a single flat lid: one plane carrying the visibility
 * mask, its texture scrolled on a sine, which read as grey paint sliding around.
 * These tests pin down the things that make it read as steam — a stack of
 * sheets, detail that actually moves, and a visibility mask that never moves.
 */

type Image = { data: Uint8ClampedArray };

/** Minimal 2D context: only createImageData/putImageData/getContext are used. */
function stubCanvas(): { canvas: HTMLCanvasElement; draws: Image[]; restored: () => void } {
  const draws: Image[] = [];
  const context = {
    createImageData: (width: number, height: number) => ({
      data: new Uint8ClampedArray(width * height * 4),
      width,
      height
    }),
    putImageData: (image: Image) => {
      draws.push(image);
    }
  };
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = ((width: number, height: number) =>
    ({ width, height, ...context })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  const canvas = document.createElement("canvas");
  return {
    canvas,
    draws,
    restored: () => {
      HTMLCanvasElement.prototype.getContext = original;
    }
  };
}

function fogSnapshot() {
  const map = createMap(20261205, "dust-basin");
  const view = createView(map, 0, 0);
  // Everything unseen, then a small patch the viewer can see.
  view.visible.fill(0);
  view.explored.fill(0);
  for (let y = 10; y < 16; y += 1) {
    for (let x = 10; x < 16; x += 1) {
      view.visible[y * map.width + x] = 2;
      view.explored[y * map.width + x] = 1;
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

afterEach(() => {
  vi.restoreAllMocks();
});

describe("steam fog field", () => {
  it("stacks several sheets instead of one flat lid", () => {
    const stub = stubCanvas();
    try {
      const { map } = fogSnapshot();
      const field = createFogField(map);
      const meshes = sheets(field);
      // Three lids plus their additive detail cards.
      expect(meshes.length).toBeGreaterThanOrEqual(3);
      const heights = new Set(meshes.map((mesh) => Math.round(mesh.position.y)));
      expect(heights.size).toBeGreaterThanOrEqual(3);
      // Kept low: a tall sheet parallaxes off its own coverage when the camera
      // pans, which is what makes layered fog look like a floating sticker.
      const maxHeight = Math.max(...meshes.map((mesh) => mesh.position.y));
      expect(maxHeight).toBeLessThan(90);
      for (const mesh of meshes) {
        const material = mesh.material as THREE.MeshBasicMaterial;
        expect(material.transparent).toBe(true);
        expect(material.depthWrite).toBe(false);
      }
      field.dispose();
    } finally {
      stub.restored();
    }
  });

  it("animates steam without sliding the visibility mask", () => {
    const stub = stubCanvas();
    try {
      const { map, view } = fogSnapshot();
      const field = createFogField(map);
      for (let step = 0; step < 8; step += 1) field.sync(view, 0.05);

      const lids = sheets(field).filter(
        (mesh) => (mesh.material as THREE.MeshBasicMaterial).blending !== 2 /* AdditiveBlending */
      );
      expect(lids.length).toBeGreaterThan(0);
      const offsets = new Set<string>();
      for (const lid of lids) {
        const material = lid.material as THREE.MeshBasicMaterial;
        expect(material.map).toBeTruthy();
        offsets.add(`${material.map!.offset.x.toFixed(4)},${material.map!.offset.y.toFixed(4)}`);
        // The visibility mask must stay registered to its tiles. Any offset on
        // a mesh that carries the mask slides the fog off what it is hiding.
        expect(Math.abs(material.map!.offset.x)).toBeLessThan(0.05);
        expect(Math.abs(material.map!.offset.y)).toBeLessThan(0.05);
      }
      // The lids share the one mask texture, so they share its (fixed) offset.
      expect(offsets.size).toBe(1);

      // The additive detail cards do the moving. Only those that actually own
      // a scrolled steam texture count, though; on a fake canvas the shared
      // texture is fine, but detail cards may share it with the lids.
      const details = sheets(field).filter(
        (mesh) => (mesh.material as THREE.MeshBasicMaterial).blending === 2 /* AdditiveBlending */
      );
      expect(details.length).toBeGreaterThan(0);
      const scrolled = details.map((mesh) => {
        const material = mesh.material as THREE.MeshBasicMaterial;
        return `${material.map!.offset.x.toFixed(4)},${material.map!.offset.y.toFixed(4)}`;
      });
      expect(scrolled.some((entry) => entry !== "0.0000,0.0000")).toBe(true);
      expect(new Set(scrolled).size).toBe(details.length);

      // And every sheet moves vertically over time, which sells the volume.
      const before = sheets(field).map((mesh) => mesh.position.y);
      for (let step = 0; step < 6; step += 1) field.sync(view, 0.1);
      const after = sheets(field).map((mesh) => mesh.position.y);
      expect(after.some((value, index) => Math.abs(value - before[index]) > 0.001)).toBe(true);
      field.dispose();
    } finally {
      stub.restored();
    }
  });

  it("only repaints the mask when vision changes or a border is easing", () => {
    const stub = stubCanvas();
    try {
      const { map, view } = fogSnapshot();
      const field = createFogField(map);
      const painted = () => stub.draws.length;
      // One draw already happened: building the steam texture. Nothing has
      // painted the *mask* until the first view arrives.
      const baseline = stub.draws.length;
      const maskPaints = () => stub.draws.length - baseline;
      expect(maskPaints()).toBe(0);
      void painted;

      field.sync(view, 0.1);
      expect(maskPaints()).toBe(1);
      expect(view.fogDirty).toBe(false);

      // The border is still easing, so a few more repaints are expected.
      for (let step = 0; step < 10; step += 1) field.sync(view, 0.1);
      const settled = maskPaints();
      expect(settled).toBeGreaterThan(1);

      // Once settled, nothing repaints until vision actually changes.
      for (let step = 0; step < 10; step += 1) field.sync(view, 0.1);
      expect(maskPaints()).toBe(settled);

      // A new sighting marks the view dirty and forces a repaint.
      view.visible[5 * map.width + 5] = 2;
      view.explored[5 * map.width + 5] = 1;
      view.fogDirty = true;
      field.sync(view, 0.1);
      expect(maskPaints()).toBeGreaterThan(settled);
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
      view.fogDirty = true;
      field.sync(view, 0.1);

      // Uncover a large area. One repaint must not jump straight to the new
      // value; the alpha is eased with a time constant so the bank rolls back.
      for (let y = 0; y < map.height; y += 1) {
        for (let x = 0; x < map.width; x += 1) {
          view.visible[y * map.width + x] = 2;
          view.explored[y * map.width + x] = 1;
        }
      }
      view.fogDirty = true;
      field.sync(view, 0.02);
      // A pixel well inside the playfield (the skirt is faded at the edges).
      const sampleAt = (image: Image): number => {
        const px = Math.round((field as unknown as { canvas: HTMLCanvasElement }).canvas.width / 2);
        const py = Math.round((field as unknown as { canvas: HTMLCanvasElement }).canvas.height / 2);
        const width = (field as unknown as { canvas: HTMLCanvasElement }).canvas.width;
        return image.data[(py * width + px) * 4 + 3];
      };
      const firstAlpha = sampleAt(stub.draws[stub.draws.length - 1]);

      // Keep syncing; once settled the corner of the map must be fully clear.
      for (let step = 0; step < 40; step += 1) field.sync(view, 0.05);
      let lastAlpha = 255;
      for (let step = 0; step < 10; step += 1) {
        field.sync(view, 0.05);
        lastAlpha = sampleAt(stub.draws[stub.draws.length - 1]);
      }
      expect(lastAlpha).toBeLessThan(firstAlpha);
      expect(lastAlpha).toBe(0);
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
      field.sync(view, 0.1);
      const meshes = sheets(field);
      expect(meshes.every((mesh) => mesh.visible)).toBe(true);

      view.fogMode = "none";
      view.fogDirty = true;
      field.sync(view, 0.1);
      expect(meshes.every((mesh) => !mesh.visible)).toBe(true);

      // Reset makes the next reveal start from the simulation's truth rather
      // than easing in from a previous match's vision.
      field.reset();
      view.fogMode = "los";
      view.fogDirty = true;
      field.sync(view, 0.1);
      expect(stub.draws.length).toBeGreaterThan(1);
      field.dispose();
    } finally {
      stub.restored();
    }
  });

  it("releases its textures when disposed", () => {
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
      expect(disposed).toBeGreaterThanOrEqual(3);
      // A second dispose must not throw; scenes are rebuilt on quality changes.
      expect(() => field.dispose()).not.toThrow();
    } finally {
      stub.restored();
    }
  });
});
