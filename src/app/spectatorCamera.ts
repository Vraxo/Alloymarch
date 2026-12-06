import type { Vec2 } from "../game/types";

export const SPECTATOR_MAX_PAN_SPEED = 220;
export const SPECTATOR_MIN_PAN_SPEED = 24;

/**
 * Pure framing math for the menu's spectator camera. Keeping this separate
 * from the renderer makes the "never show the void" guarantee testable.
 */
export interface SpectatorViewport {
  worldWidth: number;
  worldHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  /** Orthographic camera height in world units. */
  viewHeight: number;
  zoom: number;
  margin?: number;
}

export interface SpectatorBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  halfWidth: number;
  halfDepth: number;
}

export function spectatorBounds(viewport: SpectatorViewport): SpectatorBounds {
  const aspect = viewport.viewportWidth / Math.max(1, viewport.viewportHeight);
  const zoom = Math.max(0.01, viewport.zoom);
  const margin = viewport.margin ?? 32;
  const halfWidth = (viewport.viewHeight * aspect) / (2 * zoom);
  // The battlefield camera deliberately stretches its vertical frustum so a
  // world-space square covers the same pixels in both axes. On the ground,
  // that leaves exactly viewHeight / 2 world units of depth on each side.
  const halfDepth = viewport.viewHeight / (2 * zoom);
  const marginX = halfWidth + margin;
  const marginY = halfDepth + margin;
  return {
    // On an unusually small map the camera can only centre.
    minX: marginX * 2 >= viewport.worldWidth ? viewport.worldWidth / 2 : marginX,
    maxX: marginX * 2 >= viewport.worldWidth ? viewport.worldWidth / 2 : viewport.worldWidth - marginX,
    minY: marginY * 2 >= viewport.worldHeight ? viewport.worldHeight / 2 : marginY,
    maxY: marginY * 2 >= viewport.worldHeight ? viewport.worldHeight / 2 : viewport.worldHeight - marginY,
    halfWidth,
    halfDepth
  };
}

export function clampSpectatorFocus(point: Vec2, viewport: SpectatorViewport): Vec2 {
  const bounds = spectatorBounds(viewport);
  return {
    x: Math.min(bounds.maxX, Math.max(bounds.minX, point.x)),
    y: Math.min(bounds.maxY, Math.max(bounds.minY, point.y))
  };
}

/**
 * Picks a zoom that keeps the viewport inside the map on very wide displays.
 * Normally the preferred (zoomed-in) framing wins; on a super-ultrawide
 * monitor the camera tightens instead of exposing the void at the sides.
 */
/** Moves the camera toward a target by at most a cinematic walk per frame. */
export function stepSpectatorCamera(current: Vec2, target: Vec2, dt: number): Vec2 {
  const dx = target.x - current.x;
  const dy = target.y - current.y;
  const distance = Math.hypot(dx, dy);
  if (distance <= 0.1) return { ...current };
  const speed = Math.min(
    SPECTATOR_MAX_PAN_SPEED,
    Math.max(SPECTATOR_MIN_PAN_SPEED, distance * 0.8)
  );
  const step = Math.min(distance, speed * Math.max(0, dt));
  return {
    x: current.x + (dx / distance) * step,
    y: current.y + (dy / distance) * step
  };
}

export function fitSpectatorZoom(viewport: SpectatorViewport, preferred = viewport.zoom): number {
  const aspect = viewport.viewportWidth / Math.max(1, viewport.viewportHeight);
  const margin = viewport.margin ?? 32;
  const availableWidth = Math.max(1, viewport.worldWidth - margin * 2);
  const availableHeight = Math.max(1, viewport.worldHeight - margin * 2);
  const fit = Math.max(
    (viewport.viewHeight * aspect) / availableWidth,
    viewport.viewHeight / availableHeight
  );
  return Math.max(preferred, fit);
}
