import { unitDefinition } from "../content/units";
import { acquireTarget, addEffect, canWeaponTarget, tryFireAtTarget, targetInRange, weaponFor } from "./combat";
import { angleBetween, distance } from "../engine/math";
import type { SimContext } from "./context";
import { advanceUnit, isAirUnit, moveGoalNear, stopUnit } from "./movement";
import { promoteBuilderJob } from "./builderJobs";
import type { BuildingState, UnitState, WeaponSpec } from "./types";

/**
 * Unit orders: movement intent, engineering work and weapon release.
 *
 * The rule of thumb: `movement.ts` moves, `combat.ts` resolves damage, and this
 * module decides *what* a unit should be doing this tick.
 */
export function updateUnits(ctx: SimContext, dt: number): void {
  for (const entity of ctx.state.entities) {
    if (entity.category !== "unit") continue;
    if (!ctx.byId.has(entity.id)) continue;
    entity.cooldown = Math.max(0, entity.cooldown - dt);
    updateUnit(ctx, entity, dt);
    selfRepair(ctx, entity, dt);
  }
}

/**
 * Point the weapon at a target. This writes `aim`, never `facing`: a tank that
 * stops to shoot keeps the heading it drove in on instead of pirouetting
 * toward whatever it is currently firing at.
 */
function aimAt(unit: UnitState, target: { x: number; y: number }): void {
  unit.aim = angleBetween(unit, target);
}

function updateUnit(ctx: SimContext, unit: UnitState, dt: number): void {
  const weapon = weaponFor(unit);
  const order = unit.order;

  switch (order.mode) {
    case "build":
      if (handleEngineeringOrder(ctx, unit, dt, "build") === "done") promoteBuilderJob(unit, ctx.state);
      return;
    case "repair":
      if (handleEngineeringOrder(ctx, unit, dt, "repair") === "done") promoteBuilderJob(unit, ctx.state);
      return;
    case "attack":
      handleAttackOrder(ctx, unit, weapon, dt);
      return;
    case "move":
      // Mobile formations keep shooting while they reposition. Weapons with
      // `requiresStop` (artillery) are the deliberate exception.
      if (weapon && !weapon.requiresStop) fireAtAcquiredTarget(ctx, unit, weapon);
      if (advanceUnit(ctx, unit, dt) === "arrived") stopUnit(unit);
      return;
    case "attack-move":
      handleAttackMove(ctx, unit, weapon, dt);
      return;
    case "hold":
      if (weapon) fireAtAcquiredTarget(ctx, unit, weapon);
      return;
    case "idle":
    default:
      if (weapon) fireAtAcquiredTarget(ctx, unit, weapon);
      return;
  }
}

function handleAttackMove(ctx: SimContext, unit: UnitState, weapon: WeaponSpec | undefined, dt: number): void {
  let engaged = false;
  if (weapon) {
    engaged = fireAtAcquiredTarget(ctx, unit, weapon);
  }
  if (engaged && weapon?.requiresStop) return;
  if (advanceUnit(ctx, unit, dt) === "arrived") stopUnit(unit);
}

function handleAttackOrder(ctx: SimContext, unit: UnitState, weapon: WeaponSpec | undefined, dt: number): void {
  const order = unit.order;
  const target = order.targetId !== null ? ctx.byId.get(order.targetId) : undefined;

  if (!weapon || !target || target.team === unit.team) {
    stopUnit(unit);
    return;
  }

  if (!canWeaponTarget(weapon, target)) {
    stopUnit(unit);
    return;
  }

  if (targetInRange(unit, target, weapon)) {
    unit.path = [];
    aimAt(unit, target);
    tryFireAtTarget(ctx, unit, target, weapon);
    return;
  }

  moveGoalNear(ctx, unit, target, "attack");
  advanceUnit(ctx, unit, dt);
}

function handleEngineeringOrder(
  ctx: SimContext,
  unit: UnitState,
  dt: number,
  mode: "build" | "repair"
): "working" | "done" {
  const order = unit.order;
  const target = order.targetId !== null ? ctx.byId.get(order.targetId) : undefined;
  const building = mode === "build" ? (target as BuildingState | undefined) : undefined;

  if (!target || target.team !== unit.team) return "done";

  if (mode === "build") {
    if (!building || building.category !== "building" || building.built) return "done";
  } else if (target.hp >= target.maxHp) {
    return "done";
  }

  const def = unitDefinition(unit.kind);
  const builder = def.builder;
  if (!builder) return "done";

  // Hysteresis: an engineer that has stopped to work only resumes walking once
  // the target slips clearly out of range. Without the buffer, separation
  // shoving it a few units made it stutter between walking and working.
  const workRange = builder.range + target.radius;
  const approachLeg = unit.path.length > 0;
  if (distance(unit, target) > workRange + (approachLeg ? 0 : 18)) {
    moveGoalNear(ctx, unit, target, mode === "build" ? "build" : "repair");
    advanceUnit(ctx, unit, dt);
    return "working";
  }

  unit.path = [];
  aimAt(unit, target);

  if (mode === "repair") {
    target.hp = Math.min(target.maxHp, target.hp + builder.repairRate * dt);
    if (ctx.state.tick % 8 === 0) addEffect(ctx, "repair", target.x, target.y, target.radius, unit.team);
  }
  return "working";
}

function fireAtAcquiredTarget(ctx: SimContext, unit: UnitState, weapon: WeaponSpec): boolean {
  let target = unit.order.targetId !== null ? ctx.byId.get(unit.order.targetId) : undefined;

  if (target && (target.team === unit.team || !canWeaponTarget(weapon, target))) {
    target = undefined;
    unit.order.targetId = null;
  }

  if (!target) {
    const acquired = acquireTarget(ctx, unit, weapon);
    if (!acquired) return false;
    unit.order.targetId = acquired.id;
    target = acquired;
  }

  if (!targetInRange(unit, target, weapon)) return false;
  const fired = tryFireAtTarget(ctx, unit, target, weapon);
  if (fired) aimAt(unit, target);
  return fired;
}

function selfRepair(ctx: SimContext, unit: UnitState, dt: number): void {
  if (unit.kind !== "combat-engineer") return;
  if (ctx.state.time - unit.lastDamageAt < 5) return;
  if (unit.hp >= unit.maxHp) return;
  unit.hp = Math.min(unit.maxHp, unit.hp + 3 * dt);
}

export function stopUnits(units: UnitState[]): void {
  for (const unit of units) stopUnit(unit);
}

export function unitWorldRadius(unit: UnitState): number {
  return unit.radius;
}

export function unitIsAir(unit: UnitState): boolean {
  return isAirUnit(unit);
}
