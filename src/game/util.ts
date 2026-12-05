import type { MatchMap, Vec2 } from "./types";

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** Keep a point inside the map rectangle, leaving room for an entity radius. */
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

export function approachZero(value: number, amount: number): number {
  if (value > 0) return Math.max(0, value - amount);
  return Math.min(0, value + amount);
}

export function formatCredits(value: number): string {
  return Math.floor(value).toLocaleString("en-US");
}

export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${rest.toString().padStart(2, "0")}`;
}
