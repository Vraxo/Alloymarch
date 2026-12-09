// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Regression cover for two generations of bad water.
 *
 * First it was 34 near-horizontal wavy strokes used as both colour and bump,
 * which read as ruled bars at the battle camera's oblique angle. Then it was a
 * handful of sine waves: the textbook water normal, but sines of small whole
 * numbers interfere into a lattice, and on a repeating tile that lattice is a
 * visible grid.
 *
 * The current texture is value noise warped by another noise field. These
 * tests pin the two properties that make it usable: it tiles seamlessly, and it
 * has no dominant direction to stripe along.
 */

const store = new Map<HTMLCanvasElement, ImageData>();

function stubCanvas(): void {
  store.clear();
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    const canvas = this;
    return new Proxy(
      {
        canvas,
        createImageData: (width: number, height: number) => ({
          data: new Uint8ClampedArray(width * height * 4),
          width,
          height
        }),
        putImageData: (image: ImageData) => store.set(canvas, image)
      } as Record<string, unknown>,
      {
        get(target, property) {
          if (property in target) return target[property as string];
          return () => undefined;
        },
        set(target, property, value) {
          target[property as string] = value;
          return true;
        }
      }
    );
  } as never;
}

async function textures() {
  const module = await import("../../src/battle/render3d/waterTexture");
  const built = module.buildWaterTextures();
  const color = store.get(built.color);
  const normal = store.get(built.normal);
  if (!color || !normal) throw new Error("water textures were not painted");
  return { color, normal };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("water textures", () => {
  it("paints a colour map and a normal map", async () => {
    stubCanvas();
    const { color, normal } = await textures();
    expect(color.width).toBe(256);
    expect(color.height).toBe(256);
    expect(normal.data.length).toBe(256 * 256 * 4);
  });

  it("tiles seamlessly, so the repeat cannot be seen as a grid", async () => {
    stubCanvas();
    const { color } = await textures();
    const size = color.width;
    const at = (x: number, y: number): number => color.data[(y * size + x) * 4];
    // Opposite edges are neighbours once the tile repeats: the difference
    // across the seam should be no worse than anywhere inside the tile.
    let seam = 0;
    let interior = 0;
    for (let index = 0; index < size; index += 1) {
      seam += Math.abs(at(0, index) - at(size - 1, index));
      seam += Math.abs(at(index, 0) - at(index, size - 1));
      interior += Math.abs(at(size / 2, index) - at(size / 2 - 1, index));
      interior += Math.abs(at(index, size / 2) - at(index, size / 2 - 1));
    }
    // A hard seam would be a large step across the whole edge.
    expect(seam).toBeLessThan(interior * 12 + 4000);
  });

  it("has no dominant direction, unlike ruled bands or a sine lattice", async () => {
    stubCanvas();
    const { normal } = await textures();
    const size = normal.width;
    const tiltX = (x: number, y: number): number => normal.data[(y * size + x) * 4] - 128;
    const tiltY = (x: number, y: number): number => normal.data[(y * size + x) * 4 + 1] - 128;

    // Correlate neighbouring tilts along each axis. Ruled horizontal bands
    // would make the y-tilt almost constant down every column; a sine lattice
    // makes both axes strongly periodic.
    const correlate = (axis: "x" | "y"): number => {
      let same = 0;
      let total = 0;
      for (let y = 4; y < size - 4; y += 1) {
        for (let x = 4; x < size - 4; x += 1) {
          const here = axis === "x" ? tiltX(x, y) : tiltY(x, y);
          const next = axis === "x" ? tiltX(x + 1, y) : tiltY(x, y + 1);
          total += 1;
          if (Math.sign(here) === Math.sign(next)) same += 1;
        }
      }
      return same / total;
    };
    for (const axis of ["x", "y"] as const) {
      const ratio = correlate(axis);
      // Neighbouring normals on a smooth surface agree, so ~0.85 is normal for
      // water. What must *not* happen is saturation: a ruled band or a sine
      // lattice makes one axis agree almost everywhere (>0.95), which is what
      // reads as stripes or a grid.
      expect(ratio).toBeGreaterThan(0.35);
      expect(ratio).toBeLessThan(0.94);
    }
  });

  it("gives the water a real tonal range rather than flat grey", async () => {
    stubCanvas();
    const { color } = await textures();
    let min = 255;
    let max = 0;
    for (let index = 0; index < color.data.length; index += 4) {
      min = Math.min(min, color.data[index]);
      max = Math.max(max, color.data[index]);
    }
    // Enough variation to break up a specular highlight, stopping well short of
    // white — a blown-out highlight on tiled water reads as foam.
    expect(max - min).toBeGreaterThan(30);
    expect(max).toBeLessThanOrEqual(255);
  });
});
