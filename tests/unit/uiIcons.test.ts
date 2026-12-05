import { describe, expect, it } from "vitest";
import { UI_ICONS, uiIconMarkup, type UiIconKey } from "../../src/app/uiIcons";

describe("pre-battle icon set", () => {
  it("provides a non-empty inline SVG for every shell icon", () => {
    const keys = Object.keys(UI_ICONS) as UiIconKey[];
    expect(keys.length).toBeGreaterThan(20);
    for (const key of keys) {
      expect(UI_ICONS[key].trim().length, `missing path for ${key}`).toBeGreaterThan(10);
      const markup = uiIconMarkup(key);
      expect(markup.startsWith("<svg")).toBe(true);
      expect(markup.endsWith("</svg>")).toBe(true);
    }
  });
});
