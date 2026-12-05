import { describe, expect, it } from "vitest";
import { mapPreviewMarkup } from "../../src/app/mapPreview";
import { MAP_PRESETS } from "../../src/game/map";

describe("map previews", () => {
  it("renders a terrain thumbnail for every preset", () => {
    const seen = new Set<string>();
    for (const preset of MAP_PRESETS) {
      const markup = mapPreviewMarkup(preset.id);
      expect(markup.startsWith("<svg")).toBe(true);
      expect(markup.endsWith("</svg>")).toBe(true);
      expect(markup).toContain("#d4873f");
      expect(markup).toContain("#ff6f4f");
      expect(markup).toContain("#63a9ff");
      seen.add(markup);
    }
    expect(seen.size).toBe(MAP_PRESETS.length);
  });
});
