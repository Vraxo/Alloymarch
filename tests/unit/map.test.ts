import { describe, expect, it } from "vitest";
import { MAP_PRESETS, createMap, isPassableTile, isPoolTile } from "../../src/game/map";
import { TERRAIN_POOL } from "../../src/game/types";

describe("map generation", () => {
  it("is deterministic for a seed and preset", () => {
    const a = createMap(20261205, "rust-pan");
    const b = createMap(20261205, "rust-pan");
    expect(a.terrain).toEqual(b.terrain);
    expect(a.spawns).toEqual(b.spawns);
    expect(a.pools).toEqual(b.pools);
  });

  it("keeps both spawns on passable, symmetric terrain for every preset", () => {
    for (const preset of MAP_PRESETS) {
      const map = createMap(99, preset.id);
      for (const spawn of Object.values(map.spawns)) {
        const tx = Math.floor(spawn.x / map.tileSize);
        const ty = Math.floor(spawn.y / map.tileSize);
        expect(isPassableTile(map, tx, ty)).toBe(true);
      }
      const [left, right] = map.spawns;
      expect(left.x).toBeLessThan(right.x);
    }
  });

  it("exposes reachable resource pools to each side", () => {
    for (const preset of MAP_PRESETS) {
      const map = createMap(1234, preset.id);
      const poolTiles = map.terrain.filter((tile) => tile === TERRAIN_POOL).length;
      expect(poolTiles).toBeGreaterThan(20);
      const leftPools = map.pools.filter((pool) => pool.x < map.width / 2);
      const rightPools = map.pools.filter((pool) => pool.x >= map.width / 2);
      expect(leftPools.length).toBeGreaterThan(0);
      expect(rightPools.length).toBeGreaterThan(0);
      expect(map.pools.length).toBeGreaterThanOrEqual(6);
      for (const pool of map.pools) {
        expect(isPoolTile(map, pool.x, pool.y)).toBe(true);
      }
    }
  });

  it("falls back to the default preset for unknown ids", () => {
    const fallback = createMap(5, "not-a-map");
    const expected = createMap(5, MAP_PRESETS[0].id);
    expect(fallback.terrain).toEqual(expected.terrain);
  });
});
