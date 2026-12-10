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
 * Ground speed kept while the hull is pointed across its track.
 *
 * Non-zero on purpose: a turning hull should slow down, not stop. See
 * `stepToward` for what a zero floor did to re-targeted columns.
 */
const MINIMUM_GRIP = 0.28;

/**
 * How much of a step a wedged hull may shuffle sideways to work free of an
 * obstruction, as a fraction of the step it wanted to take.
 *
 * Zero is wrong: hulls deadlock in concave corners. One is wrong too: that was
 * the full-step axis translation that read as tanks sliding sideways.
 */
const LATERAL_ESCAPE = 0.2;

/**
 * Drive one sub-step toward `target`.
 *
 * The waypoint only supplies a *bearing*. Travel is always along the hull's own
 * heading, at the hull's own speed, and never along the straight line to the
 * waypoint. That distinction is the whole fix for "tanks driving diagonally
 * instead of forward": the old version slid the model along the direct line to
 * the next waypoint, so a hull that could not turn fast enough was dragged
 * sideways across its own tracks. Now a chassis that is still swinging covers
 * almost no ground until its nose points where it is going, and whatever ground
 * it does cover it covers nose-first.
 *
 * `stepDistance` is a distance budget, and the turn allowance is derived from
 * how long that ground would take at the hull's speed, so a long step cannot
 * sneak in an instant pivot.
 */
function stepToward(nav: NavGrid, unit: UnitState, target: Vec2, stepDistance: number): boolean {
  const dx = target.x - unit.x;
  const dy = target.y - unit.y;
  const distance = Math.hypot(dx, dy);
  if (distance < 0.001) return true;
  const speed = Math.max(1, unitSpeed(unit));
  const stepSeconds = Math.min(distance, stepDistance) / speed;
  const remainingTurn = steerToward(unit, Math.atan2(dy, dx), stepSeconds);
  // A hull still swinging keeps its ground speed down, but it must never be
  // *zero*: a tracked vehicle pulling a pivot turn creeps round rather than
  // standing still. The old curve was `(cos - 0.3) / 0.7`, clamped at zero,
  // which held a hull motionless until it was within ~72 degrees of its heading
  // — a tank reversing direction sat dead for a full second, and a commander
  // who re-clicked behind a moving column read that as the unit ignoring them.
  //
  // This keeps the original curve and only lifts its dead zone to
  // MINIMUM_GRIP, so mid-corner handling is untouched and a broadside turn
  // crawls instead of stopping. The speed reduction is what makes a turning hull
  // read as tracked; coming to a stop reads as a stall.
  const alignment = Math.max(0, Math.cos(Math.min(Math.PI, remainingTurn)));
  const grip = Math.max(MINIMUM_GRIP, (alignment - 0.3) / 0.7);
  const step = Math.min(distance, stepDistance) * grip;
  // Never longer than the waypoint is away: overshooting a corner then turning
  // back is what produces the little S-curves and the sense of sliding.
  const drive = Math.cos(unit.facing) * step;
  const slide = Math.sin(unit.facing) * step;
  if (tryStep(nav, unit, drive, slide)) return true;
  // Blocked on the full step: shorten it rather than changing its direction.
  //
  // This block used to fall back to `(drive, 0)` and `(0, slide)` — movement
  // along a single *world* axis. A hull facing 45 degrees that clipped a corner
  // therefore translated due-east while its nose pointed north-east, which is
  // exactly the sideways slide players reported. A tracked vehicle has no way to
  // move across its own tracks, so every fallback here stays on the heading.
  const creep = step * 0.6;
  if (tryStep(nav, unit, Math.cos(unit.facing) * creep, Math.sin(unit.facing) * creep)) return true;
  // Still wedged. This is the one place a hull may shuffle across its tracks,
  // and it is deliberately a crawl: the old code moved a full step along a single
  // world axis, so a hull facing 45 degrees translated several units due-east
  // with its nose pointed north-east — the "tanks drive sideways" report. But
  // removing the escape entirely deadlocked any hull that had to cross a concave
  // corner (measured: 12 of 16 tanks never arrived). A small clamp keeps the
  // safety valve while making the lateral movement too slow to read as sliding.
  const escapeStep = step * LATERAL_ESCAPE;
  if (Math.abs(drive) > 0.01 && tryStep(nav, unit, Math.sign(drive) * Math.min(Math.abs(drive), escapeStep), 0)) return true;
  if (Math.abs(slide) > 0.01 && tryStep(nav, unit, 0, Math.sign(slide) * Math.min(Math.abs(slide), escapeStep))) return true;
  return false;
}

export function requestPath(ctx: SimContext, unit: UnitState, goal: Vec2): boolean {
  const path = findPath(ctx.nav, { x: unit.x, y: unit.y }, goal);
  unit.path = path ?? [];
  // Failed paths retry quickly: a unit that cannot route should not sit idle
  // for most of a second while the commander watches. A *successful* path is not
  // rate-limited at all — the retry only exists to recover from a failure, and
  // charging it on success is what stalled a re-targeted hull.
  unit.order.nextRepathAt = path ? 0 : ctx.state.time + 0.35;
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
      // Waiting out a failed-path retry must not freeze the hull. Previously it
      // returned "idle" here without touching `facing`, so a commander who
      // re-targeted a moving column saw it stand still for up to a second and
      // only then begin to pivot. Turning toward where the unit wants to go
      // costs nothing and makes the wait read as "committing to the turn".
      const bearing = Math.atan2(goal.y - unit.y, goal.x - unit.x);
      steerToward(unit, bearing, dt);
      return "blocked";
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

/**
 * How far outside a target's body a unit is happy to stop.
 *
 * The range check is centre-to-centre against `weapon.range + target.radius`,
 * which means a gun can already hit from *well* outside the target's silhouette.
 * What used to happen instead: `moveGoalNear` aimed at `radius + 40`, so a unit
 * drove right up to the thing it was shooting and rubbed against it — most
 * visibly on a command centre, whose 150-unit radius dwarfs a tank's gun reach.
 *
 * Now every attacker holds at the near edge of its own envelope: in range, with
 * its hull clear of the target.
 */
/** Cushion between the hull's edge and the target's silhouette. */
const STANDOFF_MARGIN = 26;
/** Held back from the far edge of the envelope, so the stop is comfortably in. */
const REACH_MARGIN = 30;
const ENGINEER_MARGIN = 18;

/**
 * The distance from `target` at which `unit` should hold position, given how
 * far its own weapon actually reaches. Falls back to a short approach distance
 * for units with no weapon at all.
 */
export function standoffDistance(unit: UnitState, target: EntityState): number {
  const weapon = unitDefinition(unit.kind).weapon;
  // The hull must never overlap the target's silhouette, whatever the weapon.
  const clearance = target.radius + unit.radius + STANDOFF_MARGIN;
  if (!weapon) return clearance;
  // `targetInRange` compares centre-to-centre, so this is the same figure the
  // gun itself is judged against.
  const reach = weapon.range + target.radius;
  // Stop just inside the envelope: far enough out to stand off, close enough
  // that the weapon is genuinely in range the moment the hull halts.
  return Math.min(reach, Math.max(clearance, reach - REACH_MARGIN));
}

export function moveGoalNear(ctx: SimContext, unit: UnitState, target: EntityState, mode: "attack" | "build" | "repair"): void {
  unit.order.mode = mode;
  unit.order.targetId = target.id;
  const desired =
    mode === "attack"
      ? standoffDistance(unit, target)
      : target.radius + unit.radius + ENGINEER_MARGIN;
  const dx = unit.x - target.x;
  const dy = unit.y - target.y;
  const length = Math.hypot(dx, dy) || 1;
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
