import { buildingDefinition } from "../content/buildings";
import { isPassableTile, worldToTile } from "./map";
import { TERRAIN_POOL, type BuildingKind, type EntityState, type MatchMap } from "./types";

/** Pure placement rules shared by command validation and the client ghost UI. */

export function buildingTileAnchor(
  map: MatchMap,
  x: number,
  y: number,
  footprint: { w: number; h: number }
): { tileX: number; tileY: number } {
  // Pick the tile-aligned origin whose footprint centre is nearest the
  // pointer. The old floor(pointer) - floor(size / 2) form biased even-sized
  // structures up and left, so the preview sat off the cursor.
  return {
    tileX: Math.round(x / map.tileSize - footprint.w / 2),
    tileY: Math.round(y / map.tileSize - footprint.h / 2)
  };
}

export function occupiedTiles(map: MatchMap, entities: EntityState[]): Set<number> {
  const occupied = new Set<number>();
  for (const entity of entities) {
    if (entity.category !== "building") continue;
    const width = entity.footprint.w;
    const height = entity.footprint.h;
    const anchor = worldToTile(map, entity.x - (width * map.tileSize) / 2, entity.y - (height * map.tileSize) / 2);
    for (let ty = 0; ty < height; ty += 1) {
      for (let tx = 0; tx < width; tx += 1) {
        occupied.add((anchor.y + ty) * map.width + (anchor.x + tx));
      }
    }
  }
  return occupied;
}

export interface PlacementRequest {
  map: MatchMap;
  entities: EntityState[];
  kind: BuildingKind;
  tileX: number;
  tileY: number;
  /** Credits available; pass Infinity to skip the cost check (e.g. in tests). */
  credits: number;
}

export function validatePlacement(request: PlacementRequest): string | null {
  const { map, entities, kind, tileX, tileY, credits } = request;
  const def = buildingDefinition(kind);
  if (!def.buildable) return "That structure cannot be built.";
  if (credits < def.cost) return "Not enough credits.";
  if (!Number.isInteger(tileX) || !Number.isInteger(tileY)) return "Invalid build location.";

  const { w, h } = def.footprint;
  if (tileX < 1 || tileY < 1 || tileX + w > map.width - 1 || tileY + h > map.height - 1) {
    return "Outside the map.";
  }

  const occupied = occupiedTiles(map, entities);
  for (let ty = 0; ty < h; ty += 1) {
    for (let tx = 0; tx < w; tx += 1) {
      const worldTileX = tileX + tx;
      const worldTileY = tileY + ty;
      if (!isPassableTile(map, worldTileX, worldTileY)) return "Blocked terrain.";
      const isPool = map.terrain[worldTileY * map.width + worldTileX] === TERRAIN_POOL;
      if (def.requiresResourcePool && !isPool) return "Extractors must be placed on a resource pool.";
      if (!def.requiresResourcePool && isPool) return "Cannot build on a resource pool.";
      if (occupied.has(worldTileY * map.width + worldTileX)) return "Overlaps another structure.";
    }
  }
  return null;
}
