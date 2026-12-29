import type { MatchMap, Vec2 } from "./types";
import { clamp } from "../engine/math";

/**
 * Keep a point inside the map rectangle, leaving room for an entity radius.
 *
 * Returns `null` when the point was already legal, so callers can skip the
 * write instead of re-assigning the same numbers.
 *
 * @param map the match map whose playable interior (inside the rock rim) counts.
 * @param x world x of the candidate point.
 * @param y world y of the candidate point.
 * @param radius entity radius to keep clear of the rim.
 */
export function clampPointToMap(map: MatchMap, x: number, y: number, radius: number): Vec2 | null {
  const minX = map.tileSize + radius;
  const maxX = map.width * map.tileSize - map.tileSize - radius;
  const minY = map.tileSize + radius;
  const maxY = map.height * map.tileSize - map.tileSize - radius;
  const clampedX = clamp(x, minX, maxX);
  const clampedY = clamp(y, minY, maxY);
  if (clampedX === x && clampedY === y) return null;
  return { x: clampedX, y: clampedY };
}
