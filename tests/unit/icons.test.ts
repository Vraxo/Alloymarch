import { describe, expect, it } from "vitest";
import { ICONS, iconMarkup, type IconKey } from "../../src/battle/icons";
import { BUILDING_KINDS } from "../../src/content/buildings";
import { UNIT_KINDS } from "../../src/content/units";

const ACTION_KEYS: IconKey[] = ["hold", "stop", "upgrade", "move", "attack"];

describe("command card icons", () => {
  it("has an inline SVG for every unit and building kind", () => {
    for (const key of [...UNIT_KINDS, ...BUILDING_KINDS, ...ACTION_KEYS] as IconKey[]) {
      expect(ICONS[key], `missing icon for ${key}`).toBeTruthy();
      const markup = iconMarkup(key);
      expect(markup.startsWith("<svg")).toBe(true);
      expect(markup.endsWith("</svg>")).toBe(true);
      expect(markup.length).toBeGreaterThan(60);
    }
  });
});
