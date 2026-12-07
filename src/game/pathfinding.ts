import { isPlannedStructure } from "./construction";
import { isPassableTile, worldToTile, tileCenter } from "./map";
import { TERRAIN_LAVA, TERRAIN_ROCK, TERRAIN_WATER, type EntityState, type MatchMap, type Vec2 } from "./types";

/**
 * Grid A* for ground units, with straight-line smoothing.
 *
 * Blocking comes from terrain plus every building footprint. Air units ignore
 * this entirely and fly straight at their goal.
 */

export interface NavGrid {
  map: MatchMap;
  blocked: Uint8Array;
  /**
   * Soft cost multiplier per tile. Obstacle-adjacent tiles are walkable but
   * expensive, so A* prefers lanes with clearance. Units that were brushing
   * corner after corner in narrow obstacle fields would wedge there.
   */
  cost: Float32Array;
  /** Incremented whenever occupancy changes, invalidating cached paths. */
  version: number;
  cache: Map<string, Vec2[] | null>;
  lastSignature: number;
}

export function createNavGrid(map: MatchMap): NavGrid {
  const blocked = new Uint8Array(map.width * map.height);
  for (let y = 0; y < map.height; y += 1) {
    for (let x = 0; x < map.width; x += 1) {
      const terrain = map.terrain[y * map.width + x];
      blocked[y * map.width + x] = terrain === TERRAIN_ROCK || terrain === TERRAIN_WATER || terrain === TERRAIN_LAVA ? 1 : 0;
    }
  }
  const cost = new Float32Array(map.width * map.height).fill(1);
  return { map, blocked, cost, version: 1, cache: new Map(), lastSignature: 0 };
}

function tileIndex(nav: NavGrid, x: number, y: number): number {
  return y * nav.map.width + x;
}

function inBounds(nav: NavGrid, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < nav.map.width && y < nav.map.height;
}

export function isBlocked(nav: NavGrid, tx: number, ty: number): boolean {
  if (!inBounds(nav, tx, ty)) return true;
  return nav.blocked[tileIndex(nav, tx, ty)] === 1;
}

/** Refresh static + building occupancy, invalidating cached paths if needed. */
export function rebuildNavGrid(nav: NavGrid, entities: EntityState[]): void {
  const map = nav.map;
  for (let y = 0; y < map.height; y += 1) {
    for (let x = 0; x < map.width; x += 1) {
      const terrain = map.terrain[y * map.width + x];
      nav.blocked[y * map.width + x] = terrain === TERRAIN_ROCK || terrain === TERRAIN_WATER || terrain === TERRAIN_LAVA ? 1 : 0;
    }
  }

  let signature = 0x9e3779b9;
  for (const entity of entities) {
    if (entity.category !== "building") continue;
    // Plans are intangible until an engineer starts work on them.
    if (isPlannedStructure(entity)) continue;
    const tiles = buildingFootprintTiles(nav.map, entity);
    for (const tile of tiles) {
      if (!inBounds(nav, tile.x, tile.y)) continue;
      nav.blocked[tileIndex(nav, tile.x, tile.y)] = 1;
      signature = (signature * 31 + tileIndex(nav, tile.x, tile.y)) >>> 0;
    }
  }

  if (signature !== nav.lastSignature) {
    nav.lastSignature = signature;
    nav.version += 1;
    nav.cache.clear();
    refreshTileCosts(nav);
  }
}

/**
 * Tiles next to an obstacle cost more to cross. The buffer is one tile wide:
 * enough to keep columns of units out of the single-tile gaps between rocks,
 * cheap enough to stay a table lookup.
 */
const OBSTACLE_BUFFER = 1.9;

function refreshTileCosts(nav: NavGrid): void {
  const { width, height } = nav.map;
  const blocked = nav.blocked;
  const cost = nav.cost;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      if (blocked[index] === 1) {
        cost[index] = 1;
        continue;
      }
      let near = false;
      for (let oy = -1; oy <= 1 && !near; oy += 1) {
        for (let ox = -1; ox <= 1; ox += 1) {
          const nx = x + ox;
          const ny = y + oy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          if (blocked[ny * width + nx] === 1) {
            near = true;
            break;
          }
        }
      }
      cost[index] = near ? OBSTACLE_BUFFER : 1;
    }
  }
}

/**
 * A building's occupied tiles. Buildings store world centres, so the anchor is
 * derived from the declared footprint width/height. `footprint` is attached to
 * the entity by the simulation when it is created.
 */
export function buildingFootprintTiles(
  map: MatchMap,
  entity: { x: number; y: number; footprint: { w: number; h: number } }
): { x: number; y: number }[] {
  const w = entity.footprint.w;
  const h = entity.footprint.h;
  const anchor = worldToTile(map, entity.x - (w * map.tileSize) / 2, entity.y - (h * map.tileSize) / 2);
  const tiles: { x: number; y: number }[] = [];
  for (let ty = 0; ty < h; ty += 1) {
    for (let tx = 0; tx < w; tx += 1) {
      tiles.push({ x: anchor.x + tx, y: anchor.y + ty });
    }
  }
  return tiles;
}

interface HeapNode {
  index: number;
  priority: number;
}

class MinHeap {
  private nodes: HeapNode[] = [];

  get size(): number {
    return this.nodes.length;
  }

  push(node: HeapNode): void {
    this.nodes.push(node);
    let child = this.nodes.length - 1;
    while (child > 0) {
      const parent = (child - 1) >> 1;
      if (this.nodes[parent].priority <= this.nodes[child].priority) break;
      [this.nodes[parent], this.nodes[child]] = [this.nodes[child], this.nodes[parent]];
      child = parent;
    }
  }

  pop(): HeapNode | undefined {
    const top = this.nodes[0];
    const last = this.nodes.pop();
    if (!top || !last) return top;
    if (this.nodes.length === 0) return top;
    this.nodes[0] = last;
    let parent = 0;
    for (;;) {
      const left = parent * 2 + 1;
      const right = left + 1;
      let smallest = parent;
      if (left < this.nodes.length && this.nodes[left].priority < this.nodes[smallest].priority) smallest = left;
      if (right < this.nodes.length && this.nodes[right].priority < this.nodes[smallest].priority) smallest = right;
      if (smallest === parent) break;
      [this.nodes[parent], this.nodes[smallest]] = [this.nodes[smallest], this.nodes[parent]];
      parent = smallest;
    }
    return top;
  }
}

const DIRECTIONS: [number, number, number][] = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2]
];

function findNearestOpenTile(nav: NavGrid, tx: number, ty: number, maxRadius = 8): { x: number; y: number } | null {
  if (!isBlocked(nav, tx, ty)) return { x: tx, y: ty };
  for (let radius = 1; radius <= maxRadius; radius += 1) {
    let best: { x: number; y: number } | null = null;
    let bestDistance = Infinity;
    for (let dy = -radius; dy <= radius; dy += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
        const x = tx + dx;
        const y = ty + dy;
        if (isBlocked(nav, x, y)) continue;
        const distance = dx * dx + dy * dy;
        if (distance < bestDistance) {
          bestDistance = distance;
          best = { x, y };
        }
      }
    }
    if (best) return best;
  }
  return null;
}

function lineClear(nav: NavGrid, ax: number, ay: number, bx: number, by: number): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  const steps = Math.max(Math.abs(dx), Math.abs(dy)) * 2;
  if (steps === 0) return !isBlocked(nav, Math.round(ax), Math.round(ay));
  for (let step = 0; step <= steps; step += 1) {
    const t = step / steps;
    const x = Math.round(ax + dx * t);
    const y = Math.round(ay + dy * t);
    if (isBlocked(nav, x, y)) return false;
  }
  return true;
}

function smoothPath(nav: NavGrid, start: { x: number; y: number }, tiles: { x: number; y: number }[]): { x: number; y: number }[] {
  const result: { x: number; y: number }[] = [];
  let anchor = start;
  let index = 0;
  while (index < tiles.length) {
    let furthest = index;
    for (let probe = index; probe < tiles.length; probe += 1) {
      if (lineClear(nav, anchor.x, anchor.y, tiles[probe].x, tiles[probe].y)) furthest = probe;
      else break;
    }
    result.push(tiles[furthest]);
    anchor = tiles[furthest];
    index = furthest + 1;
  }
  return result;
}

/**
 * Find a world-space path. Returns `null` when unreachable. The final waypoint
 * is the exact requested point, so unit formation offsets survive smoothing.
 */
export function findPath(nav: NavGrid, from: Vec2, to: Vec2): Vec2[] | null {
  const map = nav.map;
  const startTileRaw = worldToTile(map, from.x, from.y);
  const goalTileRaw = worldToTile(map, to.x, to.y);

  const startTile = findNearestOpenTile(nav, startTileRaw.x, startTileRaw.y, 3);
  const goalTile = findNearestOpenTile(nav, goalTileRaw.x, goalTileRaw.y, 8);
  if (!startTile || !goalTile) return null;

  if (startTile.x === goalTile.x && startTile.y === goalTile.y) {
    return [to];
  }

  const cacheKey = `${nav.version}:${startTile.x},${startTile.y}:${goalTile.x},${goalTile.y}`;
  const cached = nav.cache.get(cacheKey);
  if (cached) {
    const copy = cached.map((point) => ({ ...point }));
    if (copy.length > 0) copy[copy.length - 1] = { ...to };
    return copy;
  }

  const width = map.width;
  const size = map.width * map.height;
  const gScore = new Float32Array(size).fill(Infinity);
  const cameFrom = new Int32Array(size).fill(-1);
  const closed = new Uint8Array(size);
  const startIndex = startTile.y * width + startTile.x;
  const goalIndex = goalTile.y * width + goalTile.x;
  gScore[startIndex] = 0;

  const heuristic = (x: number, y: number): number => {
    const dx = Math.abs(x - goalTile.x);
    const dy = Math.abs(y - goalTile.y);
    return (dx + dy) + (Math.SQRT2 - 2) * Math.min(dx, dy);
  };

  const open = new MinHeap();
  open.push({ index: startIndex, priority: heuristic(startTile.x, startTile.y) });

  let found = false;
  while (open.size > 0) {
    const current = open.pop();
    if (!current) break;
    if (closed[current.index]) continue;
    if (current.index === goalIndex) {
      found = true;
      break;
    }
    closed[current.index] = 1;
    const cx = current.index % width;
    const cy = Math.floor(current.index / width);

    for (const [dx, dy, cost] of DIRECTIONS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (isBlocked(nav, nx, ny)) continue;
      if (dx !== 0 && dy !== 0) {
        // Do not cut through corners of blocked tiles.
        if (isBlocked(nav, cx + dx, cy) || isBlocked(nav, cx, cy + dy)) continue;
      }
      const next = ny * width + nx;
      if (closed[next]) continue;
      const tentative = gScore[current.index] + cost * nav.cost[next];
      if (tentative < gScore[next]) {
        gScore[next] = tentative;
        cameFrom[next] = current.index;
        open.push({ index: next, priority: tentative + heuristic(nx, ny) });
      }
    }
  }

  if (!found) {
    nav.cache.set(cacheKey, null);
    return null;
  }

  const tiles: { x: number; y: number }[] = [];
  let cursor = goalIndex;
  let guard = 0;
  while (cursor !== -1 && cursor !== startIndex && guard++ < size) {
    tiles.push({ x: cursor % width, y: Math.floor(cursor / width) });
    cursor = cameFrom[cursor];
  }
  tiles.reverse();

  const smoothed = smoothPath(nav, startTile, tiles);
  const waypoints = smoothed.map((tile) => tileCenter(map, tile.x, tile.y));
  waypoints.push({ ...to });

  if (nav.cache.size > 600) nav.cache.clear();
  nav.cache.set(cacheKey, waypoints.map((point) => ({ ...point })));
  return waypoints;
}

/** Clamp a point to a passable tile, used by move commands and rally points. */
export function nearestOpenWorldPoint(nav: NavGrid, point: Vec2): Vec2 | null {
  const tile = worldToTile(nav.map, point.x, point.y);
  const open = findNearestOpenTile(nav, tile.x, tile.y, 6);
  if (!open) return null;
  if (open.x === tile.x && open.y === tile.y) return point;
  return tileCenter(nav.map, open.x, open.y);
}

export function isPassableWorldPoint(nav: NavGrid, point: Vec2): boolean {
  const tile = worldToTile(nav.map, point.x, point.y);
  if (!isPassableTile(nav.map, tile.x, tile.y)) return false;
  return !isBlocked(nav, tile.x, tile.y);
}
