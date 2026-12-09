import { buildingDefinition, buildingLevel } from "../content/buildings";
import { unitDefinition } from "../content/units";
import { DAMAGE_MULTIPLIERS, EFFECT_TTL } from "./constants";
import { isPlannedStructure } from "./construction";
import type { SimContext } from "./context";
import { isWorldPointVisible } from "./visibility";
import type {
  BuildingState,
  DamageType,
  EffectKind,
  EntityState,
  Projectile,
  SimEvent,
  TeamId,
  UnitState,
  Vec2,
  WeaponSpec
} from "./types";

/* ------------------------------------------------------------------ */
/* Queries                                                             */
/* ------------------------------------------------------------------ */

export function weaponFor(entity: EntityState): WeaponSpec | undefined {
  if (entity.category === "unit") return unitDefinition(entity.kind).weapon;
  const level = buildingLevel(entity.kind, entity.level);
  return entity.built ? level.weapon : undefined;
}

export function incomeFor(entity: BuildingState): number {
  if (!entity.built) return 0;
  return buildingLevel(entity.kind, entity.level).income ?? 0;
}

export function footprintFor(entity: EntityState): { w: number; h: number } {
  if (entity.category === "unit") return { w: 1, h: 1 };
  return buildingDefinition(entity.kind).footprint;
}

export function isEnemy(a: EntityState, b: EntityState): boolean {
  return a.team !== b.team;
}

export function canWeaponTarget(weapon: WeaponSpec, target: EntityState): boolean {
  const targetIsAir = target.category === "unit" && unitDefinition(target.kind).domain === "air";
  if (targetIsAir) return weapon.targets === "air" || weapon.targets === "both";
  return weapon.targets === "ground" || weapon.targets === "both";
}

export function distanceSquared(a: { x: number; y: number }, b: { x: number; y: number }): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

export function distance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.sqrt(distanceSquared(a, b));
}

export function effectiveRange(attacker: EntityState, target: EntityState, weapon: WeaponSpec): number {
  return weapon.range + (attacker.category === "unit" ? 0 : 0) + target.radius;
}

export function targetInRange(attacker: EntityState, target: EntityState, weapon: WeaponSpec): boolean {
  return distanceSquared(attacker, target) <= effectiveRange(attacker, target, weapon) ** 2;
}

export function acquireTarget(ctx: SimContext, attacker: EntityState, weapon: WeaponSpec): EntityState | null {
  const visibility = ctx.visibility[attacker.team];
  let best: EntityState | null = null;
  let bestDistance = Infinity;
  const range = weapon.range;
  for (const candidate of ctx.state.entities) {
    if (candidate.team === attacker.team) continue;
    if (!ctx.byId.has(candidate.id)) continue;
    if (isPlannedStructure(candidate)) continue;
    if (!canWeaponTarget(weapon, candidate)) continue;
    if (!isWorldPointVisible(visibility, ctx.state.map, candidate.x, candidate.y)) continue;
    const limit = range + candidate.radius;
    const dist = distanceSquared(attacker, candidate);
    if (dist > limit * limit) continue;
    if (dist < bestDistance) {
      bestDistance = dist;
      best = candidate;
    }
  }
  return best;
}

export function findVisibleEnemy(
  ctx: SimContext,
  team: TeamId,
  point: Vec2,
  radius: number
): EntityState | null {
  const visibility = ctx.visibility[team];
  let best: EntityState | null = null;
  let bestDistance = radius * radius;
  for (const candidate of ctx.state.entities) {
    if (candidate.team === team) continue;
    if (!ctx.byId.has(candidate.id)) continue;
    if (isPlannedStructure(candidate)) continue;
    if (!isWorldPointVisible(visibility, ctx.state.map, candidate.x, candidate.y)) continue;
    const dist = distanceSquared(point, candidate);
    if (dist <= bestDistance) {
      bestDistance = dist;
      best = candidate;
    }
  }
  return best;
}

/* ------------------------------------------------------------------ */
/* Effects and damage                                                  */
/* ------------------------------------------------------------------ */

export function addEffect(
  ctx: SimContext,
  kind: EffectKind,
  x: number,
  y: number,
  radius: number,
  team: TeamId,
  extra?: { fromX?: number; fromY?: number; fromZ?: number; z?: number }
): void {
  ctx.state.effects.push({
    id: ctx.state.nextId++,
    kind,
    x,
    y,
    z: extra?.z ?? 0,
    radius,
    ttl: EFFECT_TTL[kind] ?? 0.25,
    team,
    fromX: extra?.fromX,
    fromY: extra?.fromY,
    fromZ: extra?.fromZ
  });
}

export function pushEvent(state: { events: SimEvent[] }, event: SimEvent): void {
  state.events.push(event);
}

export function armorOf(entity: EntityState): "light" | "heavy" | "building" | "air" {
  if (entity.category === "building") return "building";
  return unitDefinition(entity.kind).armor;
}

export function scaledDamage(weaponDamage: number, damageType: DamageType, target: EntityState): number {
  return weaponDamage * DAMAGE_MULTIPLIERS[damageType][armorOf(target)];
}

/**
 * Apply damage and resolve deaths. Entities are removed from the id index
 * immediately so nothing can target a corpse during the same tick; the backing
 * array is compacted at the end of the step.
 */
export function damageEntity(
  ctx: SimContext,
  target: EntityState,
  amount: number,
  _damageType: DamageType,
  source: EntityState | null,
  sourceTeam: TeamId
): void {
  if (amount <= 0) return;
  if (!ctx.byId.has(target.id)) return;
  if (target.team === sourceTeam) return;
  // Splash and stray fire cannot erase a plan that has not begun construction.
  if (isPlannedStructure(target)) return;
  target.hp -= amount;
  target.lastDamageAt = ctx.state.time;
  if (target.hp > 0) return;
  target.hp = 0;
  destroyEntity(ctx, target, source);
}

export function destroyEntity(ctx: SimContext, target: EntityState, source: EntityState | null): void {
  if (!ctx.byId.has(target.id)) return;
  ctx.byId.delete(target.id);
  ctx.removed.add(target.id);

  const state = ctx.state;
  const owner = state.players.find((player) => player.id === target.ownerId);
  if (owner) {
    if (target.category === "unit") owner.stats.unitsLost += 1;
    else owner.stats.buildingsLost += 1;
  }

  if (source) {
    const sourceAlive = ctx.byId.get(source.id);
    if (sourceAlive && sourceAlive.category === "unit") sourceAlive.kills += 1;
    const sourceOwner = state.players.find((player) => player.id === source.ownerId);
    if (sourceOwner) sourceOwner.stats.kills += 1;
  }

  pushEvent(state, {
    type: "entity-destroyed",
    kind: target.kind,
    team: target.team,
    ownerId: target.ownerId,
    x: target.x,
    y: target.y
  });

  // Vehicles get a real blast too, sized down from a structure's, plus the
  // smaller "death" puff that lingers in the debris.
  addEffect(
    ctx,
    "explosion",
    target.x,
    target.y,
    target.radius * (target.category === "building" ? 1.6 : 1.15),
    target.team
  );
  addEffect(ctx, "death", target.x, target.y, target.radius * 1.6, target.team);
  if (target.category === "unit") {
    // Burnt-out hull stays where the vehicle died. It is a pure visual: no
    // collision, no targeting, no simulation state.
    ctx.state.effects.push({
      id: ctx.state.nextId++,
      kind: "wreck",
      x: target.x,
      y: target.y,
      z: 0,
      radius: target.radius,
      ttl: EFFECT_TTL.wreck ?? 9,
      team: target.team,
      facing: target.facing,
      modelKind: target.kind
    });
  }
}

/* ------------------------------------------------------------------ */
/* Firing                                                              */
/* ------------------------------------------------------------------ */

export function fireWeapon(ctx: SimContext, attacker: EntityState, target: EntityState, weapon: WeaponSpec): void {
  attacker.cooldown = weapon.cooldown;
  // Aim, not heading. Vehicles shoot where their turret points; the chassis
  // keeps whatever direction its tracks last put it in.
  const bearing = Math.atan2(target.y - attacker.y, target.x - attacker.x);
  if (attacker.category === "unit") attacker.aim = bearing;
  else attacker.facing = bearing;

  const muzzleX = attacker.x + Math.cos(bearing) * attacker.radius * 0.8;
  const muzzleY = attacker.y + Math.sin(bearing) * attacker.radius * 0.8;
  addEffect(ctx, "muzzle", muzzleX, muzzleY, attacker.radius * 0.5, attacker.team);

  if (weapon.projectile === "beam") {
    const damage = scaledDamage(weapon.damage, weapon.damageType, target);
    addEffect(ctx, "beam", target.x, target.y, target.radius, attacker.team, {
      fromX: muzzleX,
      fromY: muzzleY,
      fromZ: attacker.category === "building" ? 40 : 18
    });
    damageEntity(ctx, target, damage, weapon.damageType, attacker, attacker.team);
    return;
  }

  const state = ctx.state;
  const projectile: Projectile = {
    id: state.nextId++,
    team: attacker.team,
    ownerId: attacker.ownerId,
    sourceId: attacker.id,
    kind: weapon.projectile,
    x: muzzleX,
    y: muzzleY,
    z: weapon.projectile === "bomb" ? 46 : weapon.projectile === "missile" ? 26 : 16,
    targetId: target.id,
    targetX: target.x,
    targetY: target.y,
    speed: weapon.projectileSpeed,
    damage: weapon.damage,
    damageType: weapon.damageType,
    splashRadius: weapon.splashRadius ?? 0,
    canHitAir: weapon.targets === "air" || weapon.targets === "both",
    interceptable: weapon.interceptable ?? false,
    sourceKind: attacker.kind,
    originX: muzzleX,
    originY: muzzleY
  };
  state.projectiles.push(projectile);
}

/* ------------------------------------------------------------------ */
/* Projectiles                                                         */
/* ------------------------------------------------------------------ */

function impact(ctx: SimContext, projectile: Projectile, impactX: number, impactY: number): void {
  const state = ctx.state;
  const source = ctx.byId.get(projectile.sourceId) ?? null;

  if (projectile.splashRadius > 0) {
    const radiusSquared = projectile.splashRadius * projectile.splashRadius;
    for (const candidate of state.entities) {
      if (candidate.team === projectile.team) continue;
      if (!ctx.byId.has(candidate.id)) continue;
      if (candidate.category === "unit" && unitDefinition(candidate.kind).domain === "air" && !projectile.canHitAir) continue;
      if (distanceSquared({ x: impactX, y: impactY }, candidate) > radiusSquared + candidate.radius * candidate.radius) continue;
      damageEntity(
        ctx,
        candidate,
        scaledDamage(projectile.damage, projectile.damageType, candidate) * 0.75,
        projectile.damageType,
        source,
        projectile.team
      );
    }
    // A small splash is a burst, not a catastrophe. The battery on the command
    // centre throws these constantly, and a full fireball with a shockwave and
    // a dynamic light for every one of them buried the screen in blooms that
    // read louder than a building dying. Above a real blast radius it is still
    // an explosion; below it the round bursts as a compact hit.
    if (projectile.splashRadius >= BLAST_VISUAL_RADIUS) {
      addEffect(ctx, "explosion", impactX, impactY, projectile.splashRadius, projectile.team);
    } else {
      addEffect(ctx, "burst", impactX, impactY, projectile.splashRadius, projectile.team);
    }
  } else {
    addEffect(ctx, "impact", impactX, impactY, 12, projectile.team);
  }

  if (projectile.targetId !== null) {
    const target = ctx.byId.get(projectile.targetId);
    if (target && projectile.splashRadius === 0) {
      const damage = scaledDamage(projectile.damage, projectile.damageType, target);
      damageEntity(ctx, target, damage, projectile.damageType, source, projectile.team);
    }
  }
}

export function updateProjectiles(ctx: SimContext, dt: number): void {
  const state = ctx.state;
  const remaining: Projectile[] = [];

  for (const projectile of state.projectiles) {
    const target = projectile.targetId !== null ? ctx.byId.get(projectile.targetId) : undefined;
    if (target) {
      projectile.targetX = target.x;
      projectile.targetY = target.y;
    } else {
      projectile.targetId = null;
    }

    const dx = projectile.targetX - projectile.x;
    const dy = projectile.targetY - projectile.y;
    const distanceToTarget = Math.hypot(dx, dy);
    const step = projectile.speed * dt;

    if (distanceToTarget <= Math.max(step, 10)) {
      impact(ctx, projectile, projectile.targetX, projectile.targetY);
      continue;
    }

    projectile.x += (dx / distanceToTarget) * step;
    projectile.y += (dy / distanceToTarget) * step;
    remaining.push(projectile);
  }

  state.projectiles = remaining;
}

/* ------------------------------------------------------------------ */
/* Laser interception                                                  */
/* ------------------------------------------------------------------ */

const LASER_INTERCEPT_COOLDOWN = 0.14;

/**
 * Splash radius at or above which a hit is drawn as a full explosion. The
 * command centre's defensive missiles splash 45 units; artillery and bombs
 * clear this easily. Anything tighter bursts as a compact hit instead.
 */
const BLAST_VISUAL_RADIUS = 80;

export function updateLaserDefenses(ctx: SimContext, _dt: number): void {
  const state = ctx.state;
  for (const entity of state.entities) {
    if (entity.category !== "building" || !entity.built) continue;
    const level = buildingLevel(entity.kind, entity.level);
    if (!level.interceptRadius) continue;
    // Building cooldowns are already ticked by updateStructures; ticking twice
    // here would silently double the interception rate.
    if (entity.cooldown > 0) continue;

    let best: Projectile | null = null;
    let bestDistance = level.interceptRadius ** 2;
    for (const projectile of state.projectiles) {
      if (projectile.team === entity.team || !projectile.interceptable) continue;
      const dist = distanceSquared(entity, projectile);
      if (dist > bestDistance) continue;
      bestDistance = dist;
      best = projectile;
    }

    if (!best) continue;
    entity.cooldown = LASER_INTERCEPT_COOLDOWN;
    entity.facing = Math.atan2(best.y - entity.y, best.x - entity.x);
    addEffect(ctx, "intercept", best.x, best.y, 16, entity.team, {
      fromX: entity.x,
      fromY: entity.y,
      fromZ: 42
    });
    entity.kills += 1;
    state.projectiles = state.projectiles.filter((projectile) => projectile.id !== best.id);
  }
}

/* ------------------------------------------------------------------ */
/* Shared weapon tick                                                  */
/* ------------------------------------------------------------------ */

export function tryFireAtTarget(
  ctx: SimContext,
  attacker: UnitState | BuildingState,
  target: EntityState | null,
  weapon: WeaponSpec
): boolean {
  if (!target || attacker.cooldown > 0) return false;
  if (!ctx.byId.has(target.id)) return false;
  if (attacker.team === target.team) return false;
  if (isPlannedStructure(target)) return false;
  if (!canWeaponTarget(weapon, target)) return false;
  if (!targetInRange(attacker, target, weapon)) return false;
  if (!isWorldPointVisible(ctx.visibility[attacker.team], ctx.state.map, target.x, target.y)) return false;
  fireWeapon(ctx, attacker, target, weapon);
  return true;
}

export function angleTo(from: { x: number; y: number }, to: { x: number; y: number }): number {
  return Math.atan2(to.y - from.y, to.x - from.x);
}
