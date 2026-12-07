import { clampPointToMap } from "./util";
import { unitDefinition } from "../content/units";
import { findPath, isBlocked, nearestOpenWorldPoint, type NavGrid } from "./pathfinding";
import { worldToTile } from "./map";
import type { SimContext } from "./context";
import type { BuildingState, EntityState, UnitState, Vec2 } from "./types";

/**
 * Unit locomotion, soft separation and spawn placement.
 *
 * Ground units follow smoothed A* paths; aircraft fly straight. Movement never
 * decides damage or targeting — `units.ts` owns those decisions.
 */

export type MoveResult = "idle" | "moving" | "arrived" | "blocked";

function movePoint(unit: UnitState, x: number, y: number): void {
  unit.x = x;
  unit.y = y;
}

function tryStep(nav: NavGrid, unit: UnitState, dx: number, dy: number): boolean {
  const nextX = unit.x + dx;
  const nextY = unit.y + dy;
  const tile = worldToTile(nav.map, nextX, nextY);
  if (isBlocked(nav, tile.x, tile.y)) return false;
  const tileXOnly = worldToTile(nav.map, nextX, unit.y);
  const tileYOnly = worldToTile(nav.map, unit.x, nextY);
  if (isBlocked(nav, tileXOnly.x, tileXOnly.y) && isBlocked(nav, tileYOnly.x, tileYOnly.y)) return false;
  movePoint(unit, nextX, nextY);
  return true;
}

/**
 * Turn rate in radians per second for a hull of this size. Light vehicles spin
 * quickly, heavy armour takes its time — nothing snaps to a new heading.
 */
export function turnRate(unit: UnitState): number {
  const definition = unitDefinition(unit.kind);
  switch (definition.armor) {
    case "heavy":
      return 1.9;
    case "air":
      return 3.4;
    case "light":
      return 3.0;
    default:
      return 2.4;
  }
}

/**
 * Rotate `unit.facing` toward `desired` at its hull turn rate and return the
 * angle that is still un-traveled, in [0, PI]. Vehicles only move forward, so
 * travel begins once the hull is roughly aligned with the waypoint.
 */
export function steerToward(unit: UnitState, desired: number, dt: number): number {
  const rate = turnRate(unit);
  let delta = desired - unit.facing;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  const maxTurn = rate * dt;
  const applied = Math.max(-maxTurn, Math.min(maxTurn, delta));
  unit.facing += applied;
  if (Math.abs(unit.facing) > Math.PI * 4) {
    // Keep the stored heading bounded so long matches never drift into
    // precision problems.
    unit.facing = Math.atan2(Math.sin(unit.facing), Math.cos(unit.facing));
  }
  return Math.abs(delta - applied);
}

/**
 * Drive one sub-step toward `target`. This is a *distance* budget, not a time
 * budget: the turn allowance is derived from how long that distance would take
 * at the hull's speed, so a long step cannot sneak in an instant pivot.
 */
function stepToward(nav: NavGrid, unit: UnitState, target: Vec2, stepDistance: number): boolean {
  const dx = target.x - unit.x;
  const dy = target.y - unit.y;
  const distance = Math.hypot(dx, dy);
  if (distance < 0.001) return true;
  const speed = Math.max(1, unitSpeed(unit));
  const stepSeconds = Math.min(distance, stepDistance) / speed;
  const remainingTurn = steerToward(unit, Math.atan2(dy, dx), stepSeconds);
  // A hull still swinging through a hard corner keeps its ground speed down;
  // this is what stops tracked vehicles from sliding sideways into a wall.
  const alignment = Math.max(0, Math.cos(Math.min(Math.PI, remainingTurn)));
  if (alignment < 0.25) return true;
  const step = Math.min(distance, stepDistance * (0.35 + alignment * 0.65));
  const moveX = (dx / distance) * step;
  const moveY = (dy / distance) * step;
  if (tryStep(nav, unit, moveX, moveY)) return true;
  // Creep along the driven heading, then fall back to a single axis so a
  // glancing hit on a corner does not dead-stop the whole column.
  const headingX = Math.cos(unit.facing) * step * 0.6;
  const headingY = Math.sin(unit.facing) * step * 0.6;
  if (tryStep(nav, unit, headingX, headingY)) return true;
  if (Math.abs(moveX) > 0.01 && tryStep(nav, unit, moveX, 0)) return true;
  if (Math.abs(moveY) > 0.01 && tryStep(nav, unit, 0, moveY)) return true;
  return false;
}

export function requestPath(ctx: SimContext, unit: UnitState, goal: Vec2): boolean {
  const path = findPath(ctx.nav, { x: unit.x, y: unit.y }, goal);
  unit.path = path ?? [];
  // Failed paths retry quickly: a unit that cannot route should not sit idle
  // for most of a second while the commander watches.
  unit.order.nextRepathAt = ctx.state.time + (path ? 0.9 : 0.35);
  return Boolean(path);
}

/**
 * Advance along the unit's current path toward `unit.order.goal`.
 * Air units ignore the nav grid and head straight for the goal.
 */
export function advanceUnit(ctx: SimContext, unit: UnitState, dt: number, speedMultiplier = 1): MoveResult {
  const goal = unit.order.goal;
  if (!goal) return "idle";
  const isAir = isAirUnit(unit);
  const speed = unitSpeed(unit) * speedMultiplier;

  if (isAir) {
    const distance = Math.hypot(goal.x - unit.x, goal.y - unit.y);
    if (distance <= 6) return "arrived";
    // Aircraft bank into the turn instead of pivoting on a point.
    steerToward(unit, Math.atan2(goal.y - unit.y, goal.x - unit.x), dt * 1.6);
    const step = Math.min(distance, speed * dt);
    movePoint(unit, unit.x + ((goal.x - unit.x) / distance) * step, unit.y + ((goal.y - unit.y) / distance) * step);
    return "moving";
  }

  if (unit.path.length === 0) {
    if (ctx.state.time >= unit.order.nextRepathAt) {
      if (!requestPath(ctx, unit, goal)) return "blocked";
    } else {
      return "idle";
    }
  }

  let budget = speed * dt;
  let moved = false;
  while (budget > 0 && unit.path.length > 0) {
    const waypoint = unit.path[0];
    const distance = Math.hypot(waypoint.x - unit.x, waypoint.y - unit.y);
    const tolerance = unit.path.length === 1 ? 8 : 20;
    if (distance <= tolerance) {
      unit.path.shift();
      continue;
    }
    const step = Math.min(distance, budget);
    if (!stepToward(ctx.nav, unit, waypoint, step)) break;
    budget -= step;
    moved = true;
  }

  if (unit.path.length === 0) {
    const remaining = Math.hypot(goal.x - unit.x, goal.y - unit.y);
    if (remaining <= 12) return "arrived";
  }
  return moved ? "moving" : "idle";
}

export function unitSpeed(unit: UnitState): number {
  return unitDefinition(unit.kind).speed;
}

export function isAirUnit(unit: UnitState): boolean {
  return unitDefinition(unit.kind).domain === "air";
}

export function stopUnit(unit: UnitState): void {
  unit.path = [];
  unit.order.goal = null;
  unit.order.mode = "idle";
  unit.order.targetId = null;
}

export function setUnitGoal(unit: UnitState, goal: Vec2, mode: "move" | "attack-move"): void {
  unit.order.mode = mode;
  unit.order.goal = { x: goal.x, y: goal.y };
  unit.order.targetId = null;
  unit.path = [];
  unit.order.nextRepathAt = 0;
}

export function moveGoalNear(ctx: SimContext, unit: UnitState, target: EntityState, mode: "attack" | "build" | "repair"): void {
  unit.order.mode = mode;
  unit.order.targetId = target.id;
  const range = mode === "attack" ? 40 : 80;
  const dx = unit.x - target.x;
  const dy = unit.y - target.y;
  const length = Math.hypot(dx, dy) || 1;
  const desired = target.radius + range;
  unit.order.goal = {
    x: target.x + (dx / length) * desired,
    y: target.y + (dy / length) * desired
  };
  if (ctx.state.time >= unit.order.nextRepathAt || unit.path.length === 0) {
    requestPath(ctx, unit, unit.order.goal);
  }
}

/* ------------------------------------------------------------------ */
/* Separation                                                          */
/* ------------------------------------------------------------------ */

const SEPARATION_CELL = 96;

function separationPass(units: UnitState[], cellSize: number, dt: number): void {
  const buckets = new Map<number, UnitState[]>();
  const mapWidth = 100_000;
  const keyOf = (x: number, y: number): number => Math.floor(x / cellSize) * mapWidth + Math.floor(y / cellSize);

  for (const unit of units) {
    const key = keyOf(unit.x, unit.y);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(unit);
    else buckets.set(key, [unit]);
  }

  for (const unit of units) {
    const cx = Math.floor(unit.x / cellSize);
    const cy = Math.floor(unit.y / cellSize);
    for (let oy = -1; oy <= 1; oy += 1) {
      for (let ox = -1; ox <= 1; ox += 1) {
        const bucket = buckets.get((cx + ox) * mapWidth + (cy + oy));
        if (!bucket) continue;
        for (const other of bucket) {
          if (other.id <= unit.id) continue;
          const dx = other.x - unit.x;
          const dy = other.y - unit.y;
          const minDistance = unit.radius + other.radius + 2;
          const distanceSquared = dx * dx + dy * dy;
          if (distanceSquared >= minDistance * minDistance || distanceSquared === 0) continue;
          const distance = Math.sqrt(distanceSquared) || 0.001;
          const overlap = minDistance - distance;
          const pushX = (dx / distance) * overlap * 0.5;
          const pushY = (dy / distance) * overlap * 0.5;
          const maxPush = Math.max(4, (unitSpeed(unit) + unitSpeed(other)) * 0.12 * dt * 30);
          const scale = Math.min(1, maxPush / Math.max(0.001, Math.hypot(pushX, pushY)));
          unit.x -= pushX * scale;
          unit.y -= pushY * scale;
          other.x += pushX * scale;
          other.y += pushY * scale;
        }
      }
    }
  }
}

export function applySeparation(ctx: SimContext, dt: number): void {
  const ground: UnitState[] = [];
  const air: UnitState[] = [];
  for (const entity of ctx.state.entities) {
    if (entity.category !== "unit") continue;
    if (!ctx.byId.has(entity.id)) continue;
    if (isAirUnit(entity)) air.push(entity);
    else ground.push(entity);
  }
  separationPass(ground, SEPARATION_CELL, dt);
  separationPass(air, SEPARATION_CELL * 1.5, dt);

  for (const entity of ctx.state.entities) {
    if (entity.category !== "unit") continue;
    const clamped = clampPointToMap(ctx.nav.map, entity.x, entity.y, entity.radius);
    if (clamped) {
      entity.x = clamped.x;
      entity.y = clamped.y;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Spawning                                                            */
/* ------------------------------------------------------------------ */

export function findSpawnPoint(ctx: SimContext, building: BuildingState, isAir: boolean): Vec2 | null {
  if (isAir) {
    return { x: building.x, y: building.y - building.radius - 40 };
  }
  const map = ctx.state.map;
  const origin = worldToTile(map, building.x, building.y);
  const startRadius = Math.ceil(Math.max(building.footprint.w, building.footprint.h) / 2 + 1);
  for (let radius = startRadius; radius < startRadius + 8; radius += 1) {
    for (let dy = -radius; dy <= radius; dy += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
        const tx = origin.x + dx;
        const ty = origin.y + dy;
        if (isBlocked(ctx.nav, tx, ty)) continue;
        return nearestOpenWorldPoint(ctx.nav, { x: (tx + 0.5) * map.tileSize, y: (ty + 0.5) * map.tileSize });
      }
    }
  }
  return null;
}
