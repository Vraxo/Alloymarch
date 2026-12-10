import { createSimContext } from "./context";
import { TILE_SIZE, isPassableTile } from "./map";
import type { Match } from "./match";
import { spawnUnit } from "./structures";
import type { UnitKind, Vec2 } from "./types";

/**
 * Populating a match with units outside normal production.
 *
 * The benchmarks need a realistic army without waiting for factories, and the
 * in-app frame capture needs one without a long warm-up before it can measure.
 * Both want the same thing: units of a mixed roster, on open ground, obeying the
 * map's own passability rules. It lives here rather than in either caller so
 * that a capture and a benchmark cannot drift apart, and so the app never has to
 * reach into `bench/` for a fixture.
 */

/** A regular roster, so "150 units" means a realistic mix rather than 150 tanks. */
export const ARMY_MIX: UnitKind[] = [
  "builder",
  "scout",
  "tank",
  "tank",
  "hover-tank",
  "artillery",
  "heavy-tank",
  "laser-tank",
  "missile-vehicle",
  "combat-engineer",
  "gunship",
  "bomber",
  "interceptor"
];

/**
 * Open, passable tiles that hold at least `radius` clear ground around them.
 *
 * Returned in raster order, so a caller indexing with a fixed stride spreads
 * units across the map instead of clustering them.
 */
export function openTiles(match: Match, radius = 1): Vec2[] {
  const map = match.state.map;
  const out: Vec2[] = [];
  for (let ty = radius; ty < map.height - radius; ty += 1) {
    for (let tx = radius; tx < map.width - radius; tx += 1) {
      let clear = true;
      for (let oy = -radius; oy <= radius && clear; oy += 1) {
        for (let ox = -radius; ox <= radius; ox += 1) {
          if (!isPassableTile(map, tx + ox, ty + oy)) {
            clear = false;
            break;
          }
        }
      }
      if (clear) out.push({ x: tx, y: ty });
    }
  }
  return out;
}

/** World-space centre of a tile. */
export function tileCentre(tile: Vec2): Vec2 {
  return { x: (tile.x + 0.5) * TILE_SIZE, y: (tile.y + 0.5) * TILE_SIZE };
}

/**
 * Place `count` units split between both commanders on open ground.
 *
 * Units start idle; combat and steering costs only appear once they are given
 * orders, which is the caller's business.
 */
export function buildArmy(match: Match, count: number): void {
  const spawn = openTiles(match);
  if (spawn.length === 0) return;
  const ctx = createSimContext(match.state, match.nav);
  for (let index = 0; index < count; index += 1) {
    const ownerId = index % 2;
    const tile = spawn[(index * 7919) % spawn.length];
    const centre = tileCentre(tile);
    const jitter = ((index * 37) % 5) - 2;
    const kind = ARMY_MIX[index % ARMY_MIX.length];
    spawnUnit(ctx, ownerId, kind, centre.x + jitter * 6, centre.y + jitter * 6);
  }
}
