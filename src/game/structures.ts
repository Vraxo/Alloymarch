import { buildingDefinition, buildingLevel } from "../content/buildings";
import { unitDefinition } from "../content/units";
import { MAX_ENTITIES_PER_PLAYER } from "./constants";
import { promoteBuilderJob } from "./builderJobs";
import { isPlannedStructure } from "./construction";
import { acquireTarget, tryFireAtTarget, weaponFor } from "./combat";
import type { SimContext } from "./context";
import { findSpawnPoint, isAirUnit, requestPath } from "./movement";
import { footprintCenter } from "./map";
import type {
  BuildingKind,
  BuildingState,
  EntityState,
  MatchState,
  PlayerId,
  UnitKind,
  UnitState
} from "./types";

/* ------------------------------------------------------------------ */
/* Economy                                                             */
/* ------------------------------------------------------------------ */

export function updateEconomy(ctx: SimContext, dt: number): void {
  const state = ctx.state;
  const income = new Map<number, number>();
  for (const entity of state.entities) {
    if (entity.category !== "building" || !entity.built) continue;
    const level = buildingLevel(entity.kind, entity.level);
    if (!level.income) continue;
    income.set(entity.ownerId, (income.get(entity.ownerId) ?? 0) + level.income);
  }

  for (const player of state.players) {
    if (!player.alive) {
      player.income = 0;
      continue;
    }
    const perSecond = (income.get(player.id) ?? 0) * player.incomeMultiplier;
    player.income = perSecond;
    player.credits += perSecond * dt;
    player.stats.creditsEarned += perSecond * dt;
  }
}

/* ------------------------------------------------------------------ */
/* Entity construction helpers                                         */
/* ------------------------------------------------------------------ */

export function createUnitEntity(state: MatchState, ownerId: PlayerId, kind: UnitKind, x: number, y: number): UnitState {
  const player = state.players.find((entry) => entry.id === ownerId);
  const def = unitDefinition(kind);
  return {
    category: "unit",
    id: state.nextId++,
    kind,
    ownerId,
    team: player?.team ?? 0,
    x,
    y,
    hp: def.hp,
    maxHp: def.hp,
    radius: def.radius,
    vision: def.vision,
    facing: player?.team === 1 ? Math.PI : 0,
    aim: player?.team === 1 ? Math.PI : 0,
    cooldown: 0.2,
    kills: 0,
    order: { mode: "idle", goal: null, targetId: null, nextRepathAt: 0 },
    jobQueue: [],
    path: [],
    prevX: x,
    prevY: y,
    createdAt: state.time,
    lastDamageAt: -99
  };
}

export function spawnUnit(ctx: SimContext, ownerId: PlayerId, kind: UnitKind, x: number, y: number): UnitState {
  const unit = createUnitEntity(ctx.state, ownerId, kind, x, y);
  ctx.state.entities.push(unit);
  ctx.byId.set(unit.id, unit);
  const owner = ctx.state.players.find((player) => player.id === ownerId);
  if (owner) owner.stats.unitsBuilt += 1;
  ctx.state.events.push({
    type: "unit-ready",
    ownerId,
    team: unit.team,
    kind,
    x,
    y
  });
  return unit;
}

export function createBuildingEntity(
  state: MatchState,
  ownerId: PlayerId,
  kind: BuildingKind,
  tileX: number,
  tileY: number
): BuildingState {
  const player = state.players.find((entry) => entry.id === ownerId);
  const def = buildingDefinition(kind);
  const level = def.levels[0];
  const center = footprintCenter(state.map, tileX, tileY, def.footprint.w, def.footprint.h);
  return {
    category: "building",
    id: state.nextId++,
    kind,
    ownerId,
    team: player?.team ?? 0,
    x: center.x,
    y: center.y,
    hp: level.hp,
    maxHp: level.hp,
    radius: def.radius,
    vision: level.vision,
    facing: player?.team === 1 ? Math.PI : 0,
    cooldown: 0.5,
    kills: 0,
    level: 1,
    built: false,
    buildProgress: 0,
    footprint: { ...def.footprint },
    queue: [],
    upgrade: null,
    rally: null,
    createdAt: state.time,
    lastDamageAt: -99
  };
}

/* ------------------------------------------------------------------ */
/* Structures                                                          */
/* ------------------------------------------------------------------ */

export function updateStructures(ctx: SimContext, dt: number): void {
  for (const entity of ctx.state.entities) {
    if (entity.category !== "building") continue;
    if (!ctx.byId.has(entity.id)) continue;
    entity.cooldown = Math.max(0, entity.cooldown - dt);

    if (!entity.built) {
      updateConstruction(ctx, entity, dt);
      continue;
    }

    updateUpgrade(ctx, entity, dt);
    if (!entity.upgrade) updateProduction(ctx, entity, dt);
    updateRepairAura(ctx, entity, dt);

    const weapon = weaponFor(entity);
    if (weapon) {
      const target = acquireTarget(ctx, entity, weapon);
      if (target) tryFireAtTarget(ctx, entity, target, weapon);
    }
  }
}

function updateConstruction(ctx: SimContext, building: BuildingState, dt: number): void {
  const def = buildingDefinition(building.kind);
  let rate = 0;
  for (const entity of ctx.state.entities) {
    if (entity.category !== "unit") continue;
    if (!ctx.byId.has(entity.id)) continue;
    if (entity.order.mode !== "build" || entity.order.targetId !== building.id) continue;
    const builder = unitDefinition(entity.kind).builder;
    if (!builder) continue;
    const distance = Math.hypot(entity.x - building.x, entity.y - building.y);
    if (distance > builder.range + building.radius) continue;
    rate += builder.buildRate;
  }

  if (rate <= 0) return;
  advanceConstruction(ctx, building, (dt * rate) / Math.max(0.5, def.buildTime));
}

function advanceConstruction(ctx: SimContext, building: BuildingState, amount: number): void {
  if (amount <= 0 || building.built) return;
  building.buildProgress = Math.min(1, building.buildProgress + amount);
  building.hp = Math.min(building.maxHp, building.maxHp * (0.12 + 0.88 * building.buildProgress));
  if (building.buildProgress < 1) return;

  building.built = true;
  building.hp = building.maxHp;
  building.cooldown = 0.3;
  ctx.state.events.push({
    type: "building-ready",
    ownerId: building.ownerId,
    team: building.team,
    kind: building.kind,
    x: building.x,
    y: building.y
  });
  const owner = ctx.state.players.find((player) => player.id === building.ownerId);
  if (owner) owner.stats.buildingsBuilt += 1;
  for (const entity of ctx.state.entities) {
    if (entity.category !== "unit") continue;
    if (entity.order.mode === "build" && entity.order.targetId === building.id) {
      entity.order.mode = "idle";
      entity.order.targetId = null;
      entity.order.goal = null;
      entity.path = [];
      promoteBuilderJob(entity, ctx.state);
    }
  }
}

function updateProduction(ctx: SimContext, building: BuildingState, dt: number): void {
  const item = building.queue[0];
  if (!item) return;

  const owner = ctx.state.players.find((player) => player.id === building.ownerId);
  if (!owner) return;
  const owned = ctx.state.entities.reduce(
    (count, entity) => (entity.ownerId === building.ownerId && ctx.byId.has(entity.id) ? count + 1 : count),
    0
  );
  if (owned >= MAX_ENTITIES_PER_PLAYER) return;

  item.remaining -= dt;
  if (item.remaining > 0) return;
  item.remaining = 0;

  const def = unitDefinition(item.kind);
  const spawn = findSpawnPoint(ctx, building, def.domain === "air");
  if (!spawn) return;

  building.queue.shift();
  const unit = spawnUnit(ctx, building.ownerId, item.kind, spawn.x, spawn.y);

  // The factory destination is snapshotted onto every unit as it leaves the
  // production line, exactly like a move order issued at that instant.
  if (building.rally) {
    unit.order.mode = "move";
    unit.order.goal = { ...building.rally };
    unit.path = [];
    unit.order.nextRepathAt = ctx.state.time;
    if (!isAirUnit(unit)) requestPath(ctx, unit, building.rally);
  }
}

function updateUpgrade(ctx: SimContext, building: BuildingState, dt: number): void {
  const upgrade = building.upgrade;
  if (!upgrade) return;
  upgrade.remaining -= dt;
  if (upgrade.remaining > 0) return;

  const previousMax = building.maxHp;
  building.level = upgrade.targetLevel;
  const level = buildingLevel(building.kind, building.level);
  building.maxHp = level.hp;
  building.hp = Math.min(level.hp, building.hp + (level.hp - previousMax));
  building.vision = level.vision;
  building.upgrade = null;
  building.cooldown = 0.3;
  ctx.state.events.push({
    type: "upgrade-ready",
    ownerId: building.ownerId,
    team: building.team,
    kind: building.kind,
    x: building.x,
    y: building.y
  });
}

function updateRepairAura(ctx: SimContext, building: BuildingState, dt: number): void {
  const level = buildingLevel(building.kind, building.level);
  const aura = level.repairAura;
  if (!aura) return;
  const radiusSquared = aura.radius * aura.radius;
  for (const entity of ctx.state.entities) {
    if (entity.team !== building.team) continue;
    if (!ctx.byId.has(entity.id)) continue;
    if ((entity.x - building.x) ** 2 + (entity.y - building.y) ** 2 > radiusSquared) continue;
    if (entity.category === "building" && !entity.built) {
      // Repair bays only accelerate sites an engineer has already begun.
      if (aura.buildRate && !isPlannedStructure(entity)) {
        advanceConstruction(ctx, entity, (dt * aura.buildRate) / Math.max(0.5, buildingDefinition(entity.kind).buildTime));
      }
      continue;
    }
    if (entity.hp >= entity.maxHp) continue;
    entity.hp = Math.min(entity.maxHp, entity.hp + aura.rate * dt);
  }
}

export function unitCost(kind: UnitKind): number {
  return unitDefinition(kind).cost;
}

export function buildingCost(kind: BuildingKind): number {
  return buildingDefinition(kind).cost;
}

export function entityIsActive(ctx: SimContext, entity: EntityState): boolean {
  return ctx.byId.has(entity.id) && (entity.category === "unit" || entity.built);
}
