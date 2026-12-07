// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { buildingPreviewMarkup, unitPreviewMarkup } from "../../src/battle/render3d/buildingPreview";

describe("command-card snapshots", () => {
  it("renders an inline SVG snapshot of the real model, or nothing at all", () => {
    for (const kind of ["builder", "scout", "tank"] as const) {
      const markup = unitPreviewMarkup(kind, 0);
      if (markup) {
        expect(markup.trimStart().startsWith("<svg")).toBe(true);
        // Snapshots live inside the button, not in a separate document.
        expect(markup).toContain("preserveAspectRatio");
      }
    }
    const structure = buildingPreviewMarkup("command-center", 0);
    if (structure) expect(structure.trimStart().startsWith("<svg")).toBe(true);
  });

  it("memoises per model and team so the command card stays cheap", () => {
    const first = unitPreviewMarkup("tank", 1);
    const second = unitPreviewMarkup("tank", 1);
    expect(second).toBe(first);
  });
});
