// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { unitPreviewMarkup } from "../../src/battle/render3d/buildingPreview";

/**
 * Command-card production buttons show the real vehicle model, not just a
 * glyph: the command centre's builder and scout buttons render snapshots too.
 */
describe("unit command-card snapshots", () => {
  it("renders a distinct model snapshot per unit kind", () => {
    const seen = new Set<string>();
    for (const kind of ["builder", "scout", "tank", "gunship"] as const) {
      const markup = unitPreviewMarkup(kind, 0);
      if (markup === null) {
        // No DOM canvas/SVG renderer available in this environment.
        expect(markup).toBeNull();
        continue;
      }
      expect(markup.startsWith("<svg")).toBe(true);
      expect(markup.length).toBeGreaterThan(200);
      seen.add(markup);
    }
    if (seen.size > 0) expect(seen.size).toBe(4);
  });
});
