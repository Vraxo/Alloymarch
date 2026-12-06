import { describe, expect, it } from "vitest";
import { buildingTileAnchor } from "../../src/game/placement";
import type { MatchMap } from "../../src/game/types";

const map = { tileSize: 64 } as MatchMap;

describe("building placement anchor", () => {
  it.each([
    { w: 1, h: 1 },
    { w: 2, h: 2 },
    { w: 3, h: 3 },
    { w: 4, h: 2 }
  ])("centres a $w×$h footprint on the pointer", (footprint) => {
    for (let offset = 0.05; offset < 1; offset += 0.1) {
      const x = (7 + offset) * map.tileSize;
      const y = (11 + offset) * map.tileSize;
      const anchor = buildingTileAnchor(map, x, y, footprint);
      const centerX = (anchor.tileX + footprint.w / 2) * map.tileSize;
      const centerY = (anchor.tileY + footprint.h / 2) * map.tileSize;
      // A tile-aligned structure cannot land exactly under every pointer
      // position, but its centre must stay within half a tile on both axes.
      expect(Math.abs(centerX - x)).toBeLessThanOrEqual(map.tileSize / 2 + 1e-9);
      expect(Math.abs(centerY - y)).toBeLessThanOrEqual(map.tileSize / 2 + 1e-9);
    }
  });
});
