import { isPlannedStructure } from "./construction";
import { worldToTile } from "./map";
import type { EntityState, MatchMap, TeamId } from "./types";

/**
 * Line-of-sight fog of war, modelled as a radius per entity (no occlusion, as
 * in Rusted Warfare's default fog). Terrain memory ("explored") is a client
 * concern; the simulation only needs what each team can see right now.
 */

export const VISIBLE = 2;

/** A grid where every tile is clear, used by the `none` fog setting. */
export function fullVisibility(map: MatchMap): Uint8Array {
  const grid = new Uint8Array(map.width * map.height);
  grid.fill(VISIBLE);
  return grid;
}

/**
 * Fold one frame of team sight into a permanent explored grid. Used by
 * `basic` fog, where revealed ground must stay visible after units leave.
 */
export function mergeVisibility(memory: Uint8Array, visibility: Uint8Array): void {
  for (let index = 0; index < visibility.length; index += 1) {
    if (visibility[index] === VISIBLE) memory[index] = VISIBLE;
  }
}

const offsetCache = new Map<string, Int16Array>();

function offsetsForRadius(radiusTiles: number): Int16Array {
  const key = String(radiusTiles);
  const cached = offsetCache.get(key);
  if (cached) return cached;
  const offsets: number[] = [];
  const span = Math.ceil(radiusTiles);
  for (let dy = -span; dy <= span; dy += 1) {
    for (let dx = -span; dx <= span; dx += 1) {
      if (Math.hypot(dx, dy) > radiusTiles + 0.5) continue;
      offsets.push(dx, dy);
    }
  }
  const packed = Int16Array.from(offsets);
  offsetCache.set(key, packed);
  return packed;
}

export function computeTeamVisibility(map: MatchMap, entities: EntityState[], team: TeamId): Uint8Array {
  const grid = new Uint8Array(map.width * map.height);
  for (const entity of entities) {
    if (entity.team !== team) continue;
    // A blueprint has not been built yet, so it cannot light the map.
    if (isPlannedStructure(entity)) continue;
    const radiusWorld = entity.vision;
    const radiusTiles = radiusWorld / map.tileSize;
    const origin = worldToTile(map, entity.x, entity.y);
    const offsets = offsetsForRadius(radiusTiles);
    for (let i = 0; i < offsets.length; i += 2) {
      const tx = origin.x + offsets[i];
      const ty = origin.y + offsets[i + 1];
      if (tx < 0 || ty < 0 || tx >= map.width || ty >= map.height) continue;
      grid[ty * map.width + tx] = VISIBLE;
    }
  }
  return grid;
}

export function isTileVisible(grid: Uint8Array, map: MatchMap, tx: number, ty: number): boolean {
  if (tx < 0 || ty < 0 || tx >= map.width || ty >= map.height) return false;
  return grid[ty * map.width + tx] === VISIBLE;
}

export function isWorldPointVisible(grid: Uint8Array, map: MatchMap, x: number, y: number): boolean {
  const tile = worldToTile(map, x, y);
  return isTileVisible(grid, map, tile.x, tile.y);
}

export function entityIsVisible(grid: Uint8Array, map: MatchMap, entity: EntityState): boolean {
  return isWorldPointVisible(grid, map, entity.x, entity.y);
}

export function visibleEntities(
  entities: EntityState[],
  grid: Uint8Array,
  map: MatchMap,
  team: TeamId
): EntityState[] {
  return entities.filter(
    (entity) =>
      !(entity.team !== team && isPlannedStructure(entity)) &&
      (entity.team === team || isWorldPointVisible(grid, map, entity.x, entity.y))
  );
}
