// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { BUILDABLE_BUILDINGS } from "../../src/content/buildings";
import { buildingPreviewMarkup } from "../../src/battle/render3d/buildingPreview";

describe("building command snapshots", () => {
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
});
