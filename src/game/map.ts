import { nextRandom, type RngState } from "./rng";
import {
  TERRAIN_GROUND,
  TERRAIN_LAVA,
  TERRAIN_POOL,
  TERRAIN_ROCK,
  TERRAIN_WATER,
  type MapTheme,
  type MatchMap,
  type Terrain,
  type Vec2
} from "./types";

/**
 * Symmetric skirmish maps generated from a seed.
 *
 * Layouts are point-symmetric so neither spawn has a terrain advantage. Rock
 * blobs and absorption ridges are seeded, then a connectivity pass carves the
 * minimum corridor needed to keep every base and resource pool reachable.
 */

export const MAP_WIDTH = 56;
export const MAP_HEIGHT = 44;
export const TILE_SIZE = 64;

export interface MapPreset {
  id: string;
  name: string;
  description: string;
  rockBlobs: number;
  ridge: boolean;
  theme: MapTheme;
  water: boolean;
  lava: boolean;
}

/**
 * Rusted Warfare-style green theatres. The ids of the original two maps are
 * kept so saved deployments continue to resolve, but their terrain now follows
 * the grass-and-rock language of the rest of the set.
 */
export const MAP_PRESETS: MapPreset[] = [
  {
    id: "dust-basin",
    name: "Verdant Basin",
    description: "Open grass basin, wide flanks and twelve resource pools. Fast, aggressive games.",
    rockBlobs: 10,
    ridge: false,
    theme: "verdant",
    water: false,
    lava: false
  },
  {
    id: "rusted-pass",
    name: "Tidal Pass",
    description: "A river cuts the map in three, with fords and chokepoints that reward turrets.",
    rockBlobs: 14,
    ridge: false,
    theme: "verdant",
    water: true,
    lava: false
  },
  {
    id: "ember-hollow",
    name: "Ember Hollow",
    description: "Grassland broken by two glowing calderas, each ringed by a wall of volcanic rock.",
    rockBlobs: 16,
    ridge: false,
    theme: "ashen",
    water: false,
    lava: true
  },
  {
    id: "ashwater-delta",
    name: "Ashwater Delta",
    description: "A fordable river, ash-stained grass and lava fields that force long flanking routes.",
    rockBlobs: 18,
    ridge: false,
    theme: "ashen",
    water: true,
    lava: true
  }
];

/**
 * Four deployment slots, ordered so a 2v2 reads as two opposing pairs: slot 0
 * faces slot 1 across the long axis and slot 2 faces slot 3 across the short
 * one, giving each pair roughly mirrored terrain. A 1v1 uses slots 0 and 1.
 */
const BASE_TILES: Vec2[] = [
  { x: 13, y: 32 },
  { x: 42, y: 11 },
  { x: 13, y: 11 },
  { x: 42, y: 32 }
];

/** How many deployment slots the generated terrain guarantees to be usable. */
export const SPAWN_SLOTS = BASE_TILES.length;

const POOL_ANCHORS: Vec2[] = [
  { x: 12, y: 26 },
  { x: 8, y: 30 },
  { x: 18, y: 34 },
  { x: 21, y: 27 },
  { x: 33, y: 27 },
  { x: 27, y: 21 }
];

const BASE_RADIUS_TILES = 7;
const POOL_RADIUS_TILES = 1.6;
/** A resource pool is exactly one extractor cell. */
const POOL_SIZE_TILES = 1;

function mirrorAnchor(anchor: Vec2, size = POOL_SIZE_TILES): Vec2 {
  return { x: MAP_WIDTH - size - anchor.x, y: MAP_HEIGHT - size - anchor.y };
}

export function createMap(seed: number, presetId = "dust-basin"): MatchMap {
  const preset = MAP_PRESETS.find((entry) => entry.id === presetId) ?? MAP_PRESETS[0];
  const safeSeed = (seed >>> 0) || 0x5eed;
  const rng: RngState = { seed: safeSeed };
  const terrain: Terrain[] = new Array(MAP_WIDTH * MAP_HEIGHT).fill(TERRAIN_GROUND);

  const set = (x: number, y: number, value: Terrain): void => {
    if (x < 0 || y < 0 || x >= MAP_WIDTH || y >= MAP_HEIGHT) return;
    terrain[y * MAP_WIDTH + x] = value;
  };

  // No literal rock wall around the playfield: the edge of the map is simply
  // out of bounds. Interior rock blobs still shape lanes and cover.

  const allPools: Vec2[] = [];
  for (const pool of POOL_ANCHORS) {
    allPools.push(pool, mirrorAnchor(pool));
  }

  const protectedZones: { x: number; y: number; radius: number }[] = [];
  // Every deployment slot gets a clear pad, so a 2v2 has four buildable corners
  // rather than two plus whatever the rock pass happened to leave.
  for (const base of BASE_TILES) protectedZones.push({ ...base, radius: BASE_RADIUS_TILES });
  for (const pool of allPools) protectedZones.push({ x: pool.x + 0.5, y: pool.y + 0.5, radius: POOL_RADIUS_TILES });

  const isProtected = (x: number, y: number): boolean =>
    protectedZones.some((zone) => Math.hypot(zone.x - x, zone.y - y) < zone.radius);

  const paintBlob = (cx: number, cy: number, radius: number): void => {
    for (let y = Math.floor(cy - radius); y <= Math.ceil(cy + radius); y += 1) {
      for (let x = Math.floor(cx - radius); x <= Math.ceil(cx + radius); x += 1) {
        if (Math.hypot(x - cx, y - cy) > radius) continue;
        if (isProtected(x, y)) continue;
        set(x, y, TERRAIN_ROCK);
      }
    }
  };

  for (let blob = 0; blob < preset.rockBlobs; blob += 1) {
    const cx = 4 + nextRandom(rng) * (MAP_WIDTH / 2 - 8);
    const cy = 4 + nextRandom(rng) * (MAP_HEIGHT - 8);
    const radius = 1 + nextRandom(rng) * 2.2;
    paintBlob(cx, cy, radius);
    paintBlob(MAP_WIDTH - 1 - cx, MAP_HEIGHT - 1 - cy, radius);
  }

  if (preset.ridge) {
    for (let x = 6; x <= 20; x += 1) {
      for (let y = 20; y <= 23; y += 1) {
        if (isProtected(x, y)) continue;
        set(x, y, TERRAIN_ROCK);
        set(MAP_WIDTH - 1 - x, y, TERRAIN_ROCK);
      }
    }
    // Break the ridge into three lanes.
    for (const gapX of [8, 14, 19]) {
      for (let dy = -1; dy <= 2; dy += 1) {
        set(gapX, 21 + dy, TERRAIN_GROUND);
        set(gapX + 1, 21 + dy, TERRAIN_GROUND);
        set(MAP_WIDTH - 1 - gapX, 21 + dy, TERRAIN_GROUND);
        set(MAP_WIDTH - 1 - gapX - 1, 21 + dy, TERRAIN_GROUND);
      }
    }
  }

  /* ---------------- water ---------------- */

  if (preset.water) {
    // A meandering east-west river divides the map. Fords are cut afterwards so
    // every sector stays connected and land armies always have a crossing.
    for (let x = 3; x < MAP_WIDTH - 3; x += 1) {
      const centre = 19 + Math.sin((x + 4) * 0.24) * 1.35;
      for (let y = Math.floor(centre - 1); y <= Math.ceil(centre + 1); y += 1) {
        if (isProtected(x, y)) continue;
        set(x, y, TERRAIN_WATER);
      }
    }
    for (const fordX of [8, 27, 46]) {
      for (let x = fordX; x <= fordX + 1; x += 1) {
        for (let y = 15; y <= 23; y += 1) {
          set(x, y, TERRAIN_GROUND);
        }
      }
    }
  }

  /* ---------------- lava ---------------- */

  if (preset.lava) {
    const paintCaldera = (cx: number, cy: number, rx: number, ry: number): void => {
      const cells: Vec2[] = [];
      for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y += 1) {
        for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x += 1) {
          if (x < 1 || y < 1 || x >= MAP_WIDTH - 1 || y >= MAP_HEIGHT - 1) continue;
          const dx = (x - cx) / rx;
          const dy = (y - cy) / ry;
          if (dx * dx + dy * dy > 1) continue;
          if (isProtected(x, y)) continue;
          set(x, y, TERRAIN_LAVA);
          cells.push({ x, y });
        }
      }
      // Volcanic rock always borders the lava; grass never touches it directly.
      for (const cell of cells) {
        for (let dy = -2; dy <= 2; dy += 1) {
          for (let dx = -2; dx <= 2; dx += 1) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) > 2) continue;
            const x = cell.x + dx;
            const y = cell.y + dy;
            if (x < 1 || y < 1 || x >= MAP_WIDTH - 1 || y >= MAP_HEIGHT - 1) continue;
            if (isProtected(x, y)) continue;
            if (terrain[y * MAP_WIDTH + x] === TERRAIN_LAVA || terrain[y * MAP_WIDTH + x] === TERRAIN_POOL) continue;
            set(x, y, TERRAIN_ROCK);
          }
        }
      }
    };
    paintCaldera(28, 36, 4.6, 3.4);
    paintCaldera(27, 7, 4.6, 3.4);
  }

  // Resource pools are exactly the extractor footprint (1x1) and always flat.
  // Paint every pool first, then clear a one-tile apron without erasing a
  // neighbouring pool (two mirrored anchors can sit diagonally adjacent).
  for (const pool of allPools) set(pool.x, pool.y, TERRAIN_POOL);
  for (const pool of allPools) {
    for (let y = -1; y <= 1; y += 1) {
      for (let x = -1; x <= 1; x += 1) {
        if (x === 0 && y === 0) continue;
        const tx = pool.x + x;
        const ty = pool.y + y;
        if (tx < 0 || ty < 0 || tx >= MAP_WIDTH || ty >= MAP_HEIGHT) continue;
        if (terrain[ty * MAP_WIDTH + tx] === TERRAIN_POOL) continue;
        set(tx, ty, TERRAIN_GROUND);
      }
    }
  }

  const passable = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= MAP_WIDTH || y >= MAP_HEIGHT) return false;
    const tile = terrain[y * MAP_WIDTH + x];
    return tile !== TERRAIN_ROCK && tile !== TERRAIN_WATER && tile !== TERRAIN_LAVA;
  };

  const reachableFrom = (start: Vec2): Uint8Array => {
    const visited = new Uint8Array(MAP_WIDTH * MAP_HEIGHT);
    const queue: number[] = [Math.round(start.y) * MAP_WIDTH + Math.round(start.x)];
    visited[queue[0]] = 1;
    let head = 0;
    while (head < queue.length) {
      const index = queue[head++];
      const x = index % MAP_WIDTH;
      const y = Math.floor(index / MAP_WIDTH);
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1]
      ]) {
        const nx = x + dx;
        const ny = y + dy;
        const next = ny * MAP_WIDTH + nx;
        if (!passable(nx, ny) || visited[next]) continue;
        visited[next] = 1;
        queue.push(next);
      }
    }
    return visited;
  };

  const carveLine = (from: Vec2, to: Vec2, radius: number): void => {
    const steps = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y)) * 2 + 1;
    for (let step = 0; step <= steps; step += 1) {
      const t = steps === 0 ? 0 : step / steps;
      const cx = from.x + (to.x - from.x) * t;
      const cy = from.y + (to.y - from.y) * t;
      for (let y = Math.floor(cy - radius); y <= Math.ceil(cy + radius); y += 1) {
        for (let x = Math.floor(cx - radius); x <= Math.ceil(cx + radius); x += 1) {
          if (Math.hypot(x - cx, y - cy) > radius) continue;
          const tile = terrain[y * MAP_WIDTH + x];
          if (tile === TERRAIN_ROCK || tile === TERRAIN_WATER || tile === TERRAIN_LAVA) set(x, y, TERRAIN_GROUND);
        }
      }
    }
  };

  // Keep every deployment slot on one connected landmass. Diagonal pairs are
  // carved directly, and any slot still cut off gets a corridor to its partner.
  for (const [a, b] of [
    [0, 1],
    [2, 3],
    [0, 2],
    [1, 3]
  ] as const) {
    let reach = reachableFrom(BASE_TILES[a]);
    if (reach[BASE_TILES[b].y * MAP_WIDTH + BASE_TILES[b].x]) continue;
    carveLine(BASE_TILES[a], BASE_TILES[b], 3);
  }

  // Every pool must be reachable from the nearest slot, or an extractor taken
  // there would be unreachable for the commander who owns that corner.
  const nearestBase = (pool: Vec2): Vec2 => {
    let best = BASE_TILES[0];
    let bestDistance = Infinity;
    for (const base of BASE_TILES) {
      const distance = Math.hypot(base.x - pool.x, base.y - pool.y);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = base;
      }
    }
    return best;
  };
  for (const pool of allPools) {
    const anchor = { x: pool.x, y: pool.y + 1 };
    const base = nearestBase(pool);
    if (reachableFrom(base)[anchor.y * MAP_WIDTH + anchor.x]) continue;
    carveLine(anchor, base, 2);
  }

  // Flatten the base pads after everything else so construction always fits.
  for (const base of BASE_TILES) {
    for (let y = base.y - 3; y <= base.y + 3; y += 1) {
      for (let x = base.x - 3; x <= base.x + 3; x += 1) {
        if (Math.hypot(x - base.x, y - base.y) > 4) continue;
        if (terrain[y * MAP_WIDTH + x] === TERRAIN_ROCK) set(x, y, TERRAIN_GROUND);
      }
    }
  }

  const pools: Vec2[] = allPools.map((pool) => ({ x: pool.x, y: pool.y }));
  const spawns = BASE_TILES.map((base) => ({
    x: (base.x + 0.5) * TILE_SIZE,
    y: (base.y + 0.5) * TILE_SIZE
  }));

  return {
    id: preset.id,
    name: preset.name,
    theme: preset.theme,
    width: MAP_WIDTH,
    height: MAP_HEIGHT,
    tileSize: TILE_SIZE,
    terrain,
    pools,
    spawns,
    seed: safeSeed
  };
}

/* ------------------------------------------------------------------ */
/* Grid helpers                                                        */
/* ------------------------------------------------------------------ */

export function inBounds(map: MatchMap, tx: number, ty: number): boolean {
  return tx >= 0 && ty >= 0 && tx < map.width && ty < map.height;
}

export function tileIndex(map: MatchMap, tx: number, ty: number): number {
  return ty * map.width + tx;
}

export function terrainAt(map: MatchMap, tx: number, ty: number): Terrain {
  if (!inBounds(map, tx, ty)) return TERRAIN_ROCK;
  return map.terrain[tileIndex(map, tx, ty)];
}

export function isPassableTile(map: MatchMap, tx: number, ty: number): boolean {
  const terrain = terrainAt(map, tx, ty);
  return terrain !== TERRAIN_ROCK && terrain !== TERRAIN_WATER && terrain !== TERRAIN_LAVA;
}

export function isPoolTile(map: MatchMap, tx: number, ty: number): boolean {
  return terrainAt(map, tx, ty) === TERRAIN_POOL;
}

export function worldToTile(map: MatchMap, x: number, y: number): { x: number; y: number } {
  return { x: Math.floor(x / map.tileSize), y: Math.floor(y / map.tileSize) };
}

export function tileCenter(map: MatchMap, tx: number, ty: number): Vec2 {
  return { x: (tx + 0.5) * map.tileSize, y: (ty + 0.5) * map.tileSize };
}

export function footprintTiles(
  map: MatchMap,
  x: number,
  y: number,
  w: number,
  h: number
): { tileX: number; tileY: number }[] {
  const anchor = worldToTile(map, x - (w * map.tileSize) / 2, y - (h * map.tileSize) / 2);
  const tiles: { tileX: number; tileY: number }[] = [];
  for (let ty = 0; ty < h; ty += 1) {
    for (let tx = 0; tx < w; tx += 1) {
      tiles.push({ tileX: anchor.x + tx, tileY: anchor.y + ty });
    }
  }
  return tiles;
}

/** World centre for a building whose top-left tile is (tileX, tileY). */
export function footprintCenter(map: MatchMap, tileX: number, tileY: number, w: number, h: number): Vec2 {
  return {
    x: (tileX + w / 2) * map.tileSize,
    y: (tileY + h / 2) * map.tileSize
  };
}

export function clampWorld(map: MatchMap, point: Vec2): Vec2 {
  const margin = map.tileSize * 2;
  return {
    x: Math.min(Math.max(point.x, margin), map.width * map.tileSize - margin),
    y: Math.min(Math.max(point.y, margin), map.height * map.tileSize - margin)
  };
}

/** Straight-line tile walk used for placement fog checks and scouting hints. */
export function tilesAlongLine(map: MatchMap, from: Vec2, to: Vec2): { x: number; y: number }[] {
  const start = worldToTile(map, from.x, from.y);
  const end = worldToTile(map, to.x, to.y);
  const tiles: { x: number; y: number }[] = [];
  let x = start.x;
  let y = start.y;
  const dx = Math.abs(end.x - start.x);
  const dy = Math.abs(end.y - start.y);
  const sx = start.x < end.x ? 1 : -1;
  const sy = start.y < end.y ? 1 : -1;
  let error = dx - dy;
  for (let guard = 0; guard < map.width + map.height + 4; guard += 1) {
    tiles.push({ x, y });
    if (x === end.x && y === end.y) break;
    const e2 = error * 2;
    if (e2 > -dy) {
      error -= dy;
      x += sx;
    }
    if (e2 < dx) {
      error += dx;
      y += sy;
    }
  }
  return tiles;
}

export function hasLineOfSight(map: MatchMap, from: Vec2, to: Vec2): boolean {
  return tilesAlongLine(map, from, to).every((tile) => isPassableTile(map, tile.x, tile.y));
}
