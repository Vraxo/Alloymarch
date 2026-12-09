import { describe, expect, it } from "vitest";
import { blurMask } from "../../src/battle/render3d/terrain";

/**
 * Regression cover for the blotchy, hard-edged water in the screenshot.
 *
 * The shore mask used to be a 2px canvas blur plus a sine wobble applied at
 * only 8 mask pixels per tile, and that wobble also multiplied the mask's
 * *interior* down. The result was square tile edges with pinholes punched
 * through the middle of each pool.
 */

function buildMask(width: number, height: number, filled: (x: number, y: number) => boolean): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      const value = filled(x, y) ? 255 : 0;
      data[offset] = value;
      data[offset + 1] = value;
      data[offset + 2] = value;
      data[offset + 3] = 255;
    }
  }
  return data;
}

function at(data: Uint8ClampedArray, width: number, x: number, y: number): number {
  return data[(y * width + x) * 4];
}

describe("water shore mask", () => {
  it("turns a hard tile edge into a gradient", () => {
    // A 40x40 filled block in the middle of an otherwise empty mask.
    const width = 96;
    const height = 96;
    const data = buildMask(width, height, (x, y) => x >= 28 && x < 68 && y >= 28 && y < 68);
    expect(at(data, width, 27, 48)).toBe(0);
    expect(at(data, width, 48, 48)).toBe(255);

    blurMask(data, width, height, 7, 3);

    // The step is now a ramp: several intermediate levels across the bank.
    const ramp: number[] = [];
    for (let x = 20; x <= 36; x += 1) ramp.push(at(data, width, x, 48));
    const intermediate = ramp.filter((value) => value > 12 && value < 243);
    expect(intermediate.length).toBeGreaterThan(5);
    // And it rises monotonically across the shore.
    for (let index = 1; index < ramp.length; index += 1) {
      expect(ramp[index]).toBeGreaterThanOrEqual(ramp[index - 1] - 2);
    }
  });

  it("leaves the body of the pool solid", () => {
    const width = 96;
    const height = 96;
    const data = buildMask(width, height, (x, y) => x >= 24 && x < 72 && y >= 24 && y < 72);
    blurMask(data, width, height, 7, 3);
    // No pinholes in the middle: the old version wobbled the interior down too.
    // The bank is 48 mask px across, so stay clear of its blur skirt.
    for (let y = 40; y < 56; y += 1) {
      for (let x = 40; x < 56; x += 1) {
        expect(at(data, width, x, y)).toBeGreaterThanOrEqual(250);
      }
    }
  });

  it("is opaque greyscale, because alphaMap reads luminance", () => {
    const data = buildMask(32, 32, (x, y) => x > 8 && y > 8);
    blurMask(data, 32, 32, 3, 2);
    for (let index = 0; index < data.length; index += 4) {
      expect(data[index + 3]).toBe(255);
      expect(data[index]).toBe(data[index + 1]);
      expect(data[index + 1]).toBe(data[index + 2]);
    }
  });

  it("keeps the mask's own edges from bleeding in", () => {
    // Fully filled: the blur must not darken the border by sampling outside.
    const width = 24;
    const height = 24;
    const data = buildMask(width, height, () => true);
    blurMask(data, width, height, 4, 3);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        expect(at(data, width, x, y)).toBe(255);
      }
    }
  });
});
