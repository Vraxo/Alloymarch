import { describe, expect, it } from "vitest";
import { MAP_PRESETS, createMap, isPassableTile, isPoolTile } from "../../src/game/map";
import { TERRAIN_LAVA, TERRAIN_POOL, TERRAIN_ROCK, TERRAIN_WATER } from "../../src/game/types";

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
      // Pools are one extractor cell each.
      expect(poolTiles).toBe(map.pools.length);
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

  it("keeps every resource pool reachable and rings every lava field with rock", () => {
    for (const preset of MAP_PRESETS) {
      const map = createMap(424242, preset.id);
      const start = {
        x: Math.floor(map.spawns[0].x / map.tileSize),
        y: Math.floor(map.spawns[0].y / map.tileSize)
      };
      const seen = new Uint8Array(map.width * map.height);
      const queue = [start.y * map.width + start.x];
      seen[queue[0]] = 1;
      for (let head = 0; head < queue.length; head += 1) {
        const index = queue[head];
        const x = index % map.width;
        const y = Math.floor(index / map.width);
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nx = x + dx;
          const ny = y + dy;
          if (!isPassableTile(map, nx, ny)) continue;
          const next = ny * map.width + nx;
          if (seen[next]) continue;
          seen[next] = 1;
          queue.push(next);
        }
      }
      for (const pool of map.pools) {
        const reachable = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => {
          const x = pool.x + dx;
          const y = pool.y + dy;
          return x >= 0 && y >= 0 && x < map.width && y < map.height && seen[y * map.width + x] === 1;
        });
        expect(reachable, `${preset.id} pool ${pool.x},${pool.y}`).toBe(true);
      }

      for (let y = 1; y < map.height - 1; y += 1) {
        for (let x = 1; x < map.width - 1; x += 1) {
          if (map.terrain[y * map.width + x] !== TERRAIN_LAVA) continue;
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
            const neighbour = map.terrain[(y + dy) * map.width + x + dx];
            expect(neighbour === TERRAIN_LAVA || neighbour === TERRAIN_ROCK, `${preset.id} lava at ${x},${y}`).toBe(true);
          }
          expect(isPassableTile(map, x, y)).toBe(false);
        }
      }
    }
  });

  it("uses the map edge as the only boundary, without a literal rock wall", () => {
    for (const preset of MAP_PRESETS) {
      const map = createMap(77, preset.id);
      for (let x = 0; x < map.width; x += 1) {
        expect(map.terrain[x]).not.toBe(TERRAIN_ROCK);
        expect(map.terrain[(map.height - 1) * map.width + x]).not.toBe(TERRAIN_ROCK);
      }
      for (let y = 1; y < map.height - 1; y += 1) {
        expect(map.terrain[y * map.width]).not.toBe(TERRAIN_ROCK);
        expect(map.terrain[y * map.width + map.width - 1]).not.toBe(TERRAIN_ROCK);
      }
    }
  });

  it("uses unbroken water on the river maps", () => {
    const waterCount = MAP_PRESETS.filter((preset) => preset.water).map(
      (preset) => createMap(9, preset.id).terrain.filter((tile) => tile === TERRAIN_WATER).length
    );
    expect(waterCount.length).toBeGreaterThan(0);
    for (const count of waterCount) expect(count).toBeGreaterThan(20);
  });

  it("falls back to the default preset for unknown ids", () => {
    const fallback = createMap(5, "not-a-map");
    const expected = createMap(5, MAP_PRESETS[0].id);
    expect(fallback.terrain).toEqual(expected.terrain);
  });
});
