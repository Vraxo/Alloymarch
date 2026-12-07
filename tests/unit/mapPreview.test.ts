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
      expect(markup).toContain("#1c1a14");
      // Spawn markers follow the battle palettes: friendly green, enemy red.
      expect(markup).toContain("#6ee06a");
      expect(markup).toContain("#ff5a44");
      expect(markup.includes("#3f5c2e") || markup.includes("#40502f")).toBe(true);
      if (preset.water) expect(markup).toContain("#2f6d80");
      if (preset.lava) expect(markup).toContain("#c9481f");
      // Deployment must open quickly: five terrain paths, not thousands of rects.
      expect((markup.match(/<path/g) ?? []).length).toBeLessThan(40);
      expect(markup.length).toBeLessThan(15000);
      seen.add(markup);
    }
    expect(seen.size).toBe(MAP_PRESETS.length);
  });
});
