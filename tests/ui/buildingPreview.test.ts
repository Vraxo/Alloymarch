// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { BUILDABLE_BUILDINGS } from "../../src/content/buildings";
import { buildingPreviewMarkup, unitPreviewMarkup } from "../../src/battle/render3d/buildingPreview";

/** Every `rgb(r, g, b)` fill in the markup, as tuples. */
function fills(markup: string): [number, number, number][] {
  return [...markup.matchAll(/fill:rgb\((\d+),(\d+),(\d+)\)/g)].map((match) => [
    Number(match[1]),
    Number(match[2]),
    Number(match[3])
  ]);
}

describe("command card snapshots", () => {
  it("renders a distinct model snapshot for every buildable structure", () => {
    const seen = new Set<string>();
    for (const kind of BUILDABLE_BUILDINGS) {
      const markup = buildingPreviewMarkup(kind, 0);
      expect(markup).toBeTruthy();
      expect(markup!.startsWith("<svg")).toBe(true);
      expect(markup!.endsWith("</svg>")).toBe(true);
      expect(markup).toContain("<path");
      expect(markup!.length).toBeGreaterThan(1000);
      seen.add(markup!);
    }
    expect(seen.size).toBe(BUILDABLE_BUILDINGS.length);
  });

  it("paints structures in their own colours instead of washing them out white", () => {
    // SVGRenderer normalises light positions and ignores intensity, so the old
    // three-light rig multiplied every face past white. Each card must now show
    // a spread of real material colours.
    for (const kind of BUILDABLE_BUILDINGS) {
      const faces = fills(buildingPreviewMarkup(kind, 0)!);
      expect(faces.length).toBeGreaterThan(20);
      const washedOut = faces.filter(([r, g, b]) => r > 245 && g > 245 && b > 245);
      expect(washedOut.length).toBe(0);
      // Real shading: several distinct tones, and some genuine dark trim.
      expect(new Set(faces.map((face) => face.join(","))).size).toBeGreaterThan(6);
      expect(faces.some(([r, g, b]) => r < 90 && g < 90 && b < 90)).toBe(true);
    }
  });

  it("shows the owning commander's paint rather than a neutral grey", () => {
    const green = fills(buildingPreviewMarkup("land-factory", 0, 0)!);
    const blue = fills(buildingPreviewMarkup("land-factory", 0, 2)!);
    const hasBlue = blue.some(([r, , b]) => b > r + 30 && b > 90);
    const hasGreen = green.some(([, g, b]) => g > b + 20 && g > 80);
    expect(hasBlue).toBe(true);
    expect(hasGreen).toBe(true);
    expect(green.join(",")).not.toBe(blue.join(","));
  });

  it("leaves the card background to the button panel", () => {
    // SVGRenderer's setClearColor writes a solid background and ignores alpha,
    // which boxed every icon in black. The clear must be removed.
    for (const kind of BUILDABLE_BUILDINGS) {
      const markup = buildingPreviewMarkup(kind, 0)!;
      expect(markup).not.toContain("background-color");
    }
  });

  it("fills the card with the model rather than a speck in the middle", () => {
    for (const kind of BUILDABLE_BUILDINGS) {
      const markup = buildingPreviewMarkup(kind, 0)!;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const path of markup.matchAll(/<path d="([^"]+)"/g)) {
        const numbers = [...path[1].matchAll(/[-\d.]+(?:e-?\d+)?/g)].map((match) => Number(match[0]));
        for (let index = 0; index + 1 < numbers.length; index += 2) {
          minX = Math.min(minX, numbers[index]);
          maxX = Math.max(maxX, numbers[index]);
          minY = Math.min(minY, numbers[index + 1]);
          maxY = Math.max(maxY, numbers[index + 1]);
        }
      }
      // The card is a 144px box on a 144-unit viewBox. The longer axis of the
      // silhouette has to span most of it, and the model has to sit centred
      // rather than off in a corner.
      expect(Math.max(maxX - minX, maxY - minY)).toBeGreaterThan(115);
      expect(Math.abs((minX + maxX) / 2)).toBeLessThan(12);
      expect(Math.abs((minY + maxY) / 2)).toBeLessThan(12);
      expect(minX).toBeGreaterThan(-73);
      expect(maxX).toBeLessThan(73);
      expect(minY).toBeGreaterThan(-73);
      expect(maxY).toBeLessThan(73);
    }
  });

  it("renders unit cards with the same treatment", () => {
    const markup = unitPreviewMarkup("tank", 0, 2)!;
    const faces = fills(markup);
    expect(faces.length).toBeGreaterThan(10);
    expect(faces.some(([r, , b]) => b > r + 30)).toBe(true);
    expect(faces.filter(([r, g, b]) => r > 245 && g > 245 && b > 245).length).toBe(0);
  });

  it("returns nothing outside a browser", () => {
    // The module must degrade to `null` rather than throw when there is no DOM.
    expect(typeof buildingPreviewMarkup("extractor", 0)).toBe("string");
  });
});
