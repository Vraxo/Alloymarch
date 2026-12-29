import { availableUpgrades, buildingDefinition, buildingLevel, BUILDABLE_BUILDINGS } from "../content/buildings";
import { unitDefinition } from "../content/units";
import { MAX_ENTITIES_PER_PLAYER, MAX_PRODUCTION_QUEUE, MAX_SELECTION } from "./constants";
import type { BuildingLevel, Command, CommandResult, EntityState, MatchState, PlayerState, UnitState, Vec2 } from "./types";
import { setUnitGoal, stopUnit } from "./movement";
import { createBuildingEntity } from "./structures";
import { assignBuilderJob, builderQueueFull, clearBuilderQueue, isBuilderWorking } from "./builderJobs";
import { clamp, directionOf, spreadAngle } from "../engine/math";
import { validatePlacement } from "./placement";
import { isPlannedStructure } from "./construction";

/**
 * Command validation and application.
 *
 * Every input path — mouse, hotkeys, AI and multiplayer peers — goes through
 * these functions, so a command can never bypass cost, ownership or placement
 * rules. The server calls `validateCommand` before applying; the client uses it
 * for immediate UI feedback.
 */

function playerFor(state: MatchState, playerId: number): PlayerState | undefined {
  return state.players.find((player) => player.id === playerId && player.alive);
}

function gatherUnits(state: MatchState, playerId: number, ids: unknown): UnitState[] | string {
  if (!Array.isArray(ids) || ids.length === 0) return "No units selected.";
  if (ids.length > MAX_SELECTION) return "Too many units in one order.";
  const units: UnitState[] = [];
  for (const id of ids) {
    if (typeof id !== "number" || !Number.isInteger(id)) return "Invalid unit id.";
    const entity = state.entities.find((candidate) => candidate.id === id);
    if (!entity || entity.category !== "unit") return "Invalid unit id.";
    if (entity.ownerId !== playerId) return "You do not own that unit.";
    units.push(entity);
  }
  return units;
}

function finitePoint(x: unknown, y: unknown): string | null {
  if (typeof x !== "number" || typeof y !== "number") return "Invalid coordinates.";
  if (!Number.isFinite(x) || !Number.isFinite(y)) return "Invalid coordinates.";
  return null;
}

function clampToMap(state: MatchState, x: number, y: number): Vec2 {
  const margin = state.map.tileSize;
  return {
    x: clamp(x, margin, state.map.width * state.map.tileSize - margin),
    y: clamp(y, margin, state.map.height * state.map.tileSize - margin)
  };
}

export function formationOffsets(count: number, spacing: number): Vec2[] {
  const offsets: Vec2[] = [{ x: 0, y: 0 }];
  let ring = 1;
  while (offsets.length < count) {
    const total = ring * 8;
    for (let index = 0; index < total && offsets.length < count; index += 1) {
      const unit = directionOf(spreadAngle(index, total));
      offsets.push({
        x: unit.x * ring * spacing,
        y: unit.y * ring * spacing
      });
    }
    ring += 1;
  }
  return offsets;
}

function validateBuilderQueue(builders: UnitState[], queue: boolean | undefined): string | null {
  if (!queue) return null;
  for (const builder of builders) {
    if (isBuilderWorking(builder) && builderQueueFull(builder)) return "Builder job queue is full.";
  }
  return null;
}

/**
 * Pick the tier an `upgrade` command installs. An explicit `targetLevel` must
 * be an affordable-path entry whose prerequisite matches the installed level;
 * omitting it takes the first open option so legacy callers (the bot) keep
 * their linear behaviour.
 */
export function resolveUpgradeTarget(
  building: Extract<EntityState, { category: "building" }>,
  targetLevel?: number
): { level: number; entry: BuildingLevel } | string {
  const def = buildingDefinition(building.kind);
  if (targetLevel === undefined) {
    const options = availableUpgrades(building.kind, building.level);
    if (options.length === 0) return "No further upgrades.";
    return { level: options[0].level, entry: options[0].entry };
  }
  if (!Number.isInteger(targetLevel) || targetLevel < 1 || targetLevel > def.levels.length) {
    return "No further upgrades.";
  }
  if (targetLevel === building.level) return "That upgrade is already installed.";
  const entry = def.levels[targetLevel - 1];
  if (!entry?.upgradeCost || !entry.upgradeTime) return "No further upgrades.";
  if ((entry.requires ?? targetLevel - 1) !== building.level) return "Prerequisite upgrade not installed.";
  return { level: targetLevel, entry };
}

export function validateCommand(state: MatchState, command: Command): string | null {
  if (!command || typeof command !== "object") return "Invalid command.";
  if (state.phase !== "playing") return "The match is over.";
  const player = playerFor(state, command.playerId);
  if (!player) return "Unknown player.";

  switch (command.type) {
    case "move": {
      const units = gatherUnits(state, player.id, command.unitIds);
      if (typeof units === "string") return units;
      return finitePoint(command.x, command.y);
    }
    case "attack": {
      const units = gatherUnits(state, player.id, command.unitIds);
      if (typeof units === "string") return units;
      const target = state.entities.find((entity) => entity.id === command.targetId);
      if (!target || isPlannedStructure(target)) return "Target no longer exists.";
      if (target.team === player.team) return "Cannot attack an ally.";
      return null;
    }
    case "hold":
    case "stop": {
      const units = gatherUnits(state, player.id, command.unitIds);
      if (typeof units === "string") return units;
      return null;
    }
    case "build":
      return validateBuild(state, player, command);
    case "assist-build": {
      const builders = gatherUnits(state, player.id, command.builderIds);
      if (typeof builders === "string") return builders;
      if (!builders.some((unit) => unitDefinition(unit.kind).builder)) return "No engineer selected.";
      const target = state.entities.find((entity) => entity.id === command.buildingId);
      if (!target || target.category !== "building") return "Invalid construction site.";
      if (target.ownerId !== player.id) return "You do not own that site.";
      if (target.built) return "That structure is already complete.";
      return validateBuilderQueue(builders, command.queue);
    }
    case "cancel-build": {
      const target = state.entities.find((entity) => entity.id === command.buildingId);
      if (!target || target.category !== "building") return "Invalid construction site.";
      if (target.ownerId !== player.id) return "You do not own that site.";
      if (target.built) return "Completed structures cannot be cancelled.";
      return null;
    }
    case "repair": {
      const units = gatherUnits(state, player.id, command.builderIds);
      if (typeof units === "string") return units;
      if (!units.some((unit) => unitDefinition(unit.kind).builder)) return "No engineer selected.";
      const target = state.entities.find((entity) => entity.id === command.targetId);
      if (!target) return "Target no longer exists.";
      if (target.team !== player.team) return "Can only repair allies.";
      if (target.hp >= target.maxHp) return "That target is already at full health.";
      const queueError = validateBuilderQueue(units, command.queue);
      if (queueError) return queueError;
      return null;
    }
    case "produce": {
      const building = state.entities.find((entity) => entity.id === command.buildingId);
      if (!building || building.category !== "building") return "Invalid factory.";
      if (building.ownerId !== player.id) return "You do not own that factory.";
      if (!building.built) return "That factory is still under construction.";
      if (building.upgrade) return "That factory is upgrading.";
      const level = buildingLevel(building.kind, building.level);
      if (!level.produces?.includes(command.unitKind)) return "That factory cannot build that unit.";
      if (building.queue.length >= MAX_PRODUCTION_QUEUE) return "Production queue is full.";
      if (player.credits < unitDefinition(command.unitKind).cost) return "Not enough credits.";
      if (entitiesOf(state, player.id) >= MAX_ENTITIES_PER_PLAYER) return "Unit cap reached.";
      return null;
    }
    case "cancel-production": {
      const building = state.entities.find((entity) => entity.id === command.buildingId);
      if (!building || building.category !== "building") return "Invalid factory.";
      if (building.ownerId !== player.id) return "You do not own that factory.";
      if (!building.queue[command.index]) return "Nothing at that queue position.";
      return null;
    }
    case "upgrade": {
      const building = state.entities.find((entity) => entity.id === command.buildingId);
      if (!building || building.category !== "building") return "Invalid building.";
      if (building.ownerId !== player.id) return "You do not own that building.";
      if (!building.built) return "That building is still under construction.";
      if (building.upgrade) return "Already upgrading.";
      const target = resolveUpgradeTarget(building, command.targetLevel);
      if (typeof target === "string") return target;
      if (player.credits < target.entry.upgradeCost!) return "Not enough credits.";
      return null;
    }
    case "cancel-upgrade": {
      const building = state.entities.find((entity) => entity.id === command.buildingId);
      if (!building || building.category !== "building") return "Invalid building.";
      if (building.ownerId !== player.id) return "You do not own that building.";
      if (!building.upgrade) return "No upgrade in progress.";
      return null;
    }
    case "set-rally": {
      const building = state.entities.find((entity) => entity.id === command.buildingId);
      if (!building || building.category !== "building") return "Invalid building.";
      if (building.ownerId !== player.id) return "You do not own that building.";
      const level = buildingLevel(building.kind, building.level);
      if (!level.produces?.length) return "That building cannot produce units.";
      return finitePoint(command.x, command.y);
    }
    default:
      return "Unknown command.";
  }
}

function validateBuild(
  state: MatchState,
  player: PlayerState,
  command: Extract<Command, { type: "build" }>
): string | null {
  const builders = gatherUnits(state, player.id, command.builderIds);
  if (typeof builders === "string") return builders;
  if (!builders.some((unit) => unitDefinition(unit.kind).builder)) return "No engineer selected.";

  const def = buildingDefinition(command.buildingKind);
  if (!def || !BUILDABLE_BUILDINGS.includes(command.buildingKind)) return "That structure cannot be built.";
  if (!Number.isInteger(command.tileX) || !Number.isInteger(command.tileY)) return "Invalid build location.";
  if (player.credits < def.cost) return "Not enough credits.";
  if (entitiesOf(state, player.id) >= MAX_ENTITIES_PER_PLAYER) return "Unit cap reached.";
  const queueError = validateBuilderQueue(builders, command.queue);
  if (queueError) return queueError;

  return validatePlacement({
    map: state.map,
    entities: state.entities,
    kind: command.buildingKind,
    tileX: command.tileX,
    tileY: command.tileY,
    credits: player.credits,
    ownerId: player.id
  });
}

function entitiesOf(state: MatchState, playerId: number): number {
  let count = 0;
  for (const entity of state.entities) if (entity.ownerId === playerId) count += 1;
  return count;
}

/**
 * Move orders are *gently* re-targeted.
 *
 * A commander sweeping a selection, or the bot re-issuing its wave order as the
 * front drifts, produces a stream of nearly identical group orders. Wiping the
 * path and re-slotting the formation each time made columns pivot on the spot,
 * so a re-issue that lands near the unit's current goal only nudges that goal:
 * the path and its cached route survive, and only a real change (a different
 * destination, a new order mode) restarts the plan.
 */
const ORDER_SLACK = 200;

function nudgeGoal(unit: UnitState, point: Vec2): void {
  const goal = unit.order.goal!;
  const dx = point.x - goal.x;
  const dy = point.y - goal.y;
  goal.x += dx * 0.5;
  goal.y += dy * 0.5;
  // Stretch the current path's final waypoint to the new destination. Cached
  // routes keep their tile endpoints, so the goal only moves between repaths.
  const last = unit.path[unit.path.length - 1];
  if (last) {
    last.x = goal.x;
    last.y = goal.y;
  }
}

function isSameMoveOrder(unit: UnitState, point: Vec2, attackMove: boolean | undefined): boolean {
  const target = attackMove ? "attack-move" : "move";
  const goal = unit.order.goal;
  if (unit.order.mode !== target || !goal) return false;
  return Math.hypot(goal.x - point.x, goal.y - point.y) <= ORDER_SLACK;
}

export function applyCommand(state: MatchState, command: Command): CommandResult {
  const error = validateCommand(state, command);
  if (error) return { ok: false, error };
  const player = playerFor(state, command.playerId);
  if (!player) return { ok: false, error: "Unknown player." };

  switch (command.type) {
    case "move": {
      const units = gatherUnits(state, command.playerId, command.unitIds) as UnitState[];
      const goal = clampToMap(state, command.x, command.y);
      const offsets = formationOffsets(units.length, 34);
      const sorted = [...units].sort(
        (a, b) => Math.hypot(a.x - goal.x, a.y - goal.y) - Math.hypot(b.x - goal.x, b.y - goal.y)
      );
      let applied = 0;
      sorted.forEach((unit, index) => {
        const offset = offsets[index];
        const point = clampToMap(state, goal.x + offset.x, goal.y + offset.y);
        // A commander sweeping a selection, or the bot re-issuing its wave
        // order as the front drifts, must not reset units that are already
        // carrying out that same order. Re-slotting and re-pathing every tick
        // is what made columns pivot on the spot.
        if (isSameMoveOrder(unit, point, command.attackMove)) {
          nudgeGoal(unit, point);
          return;
        }
        clearBuilderQueue(unit);
        setUnitGoal(unit, point, command.attackMove ? "attack-move" : "move");
        applied += 1;
      });
      return { ok: true, applied: applied || units.length };
    }
    case "attack": {
      const units = gatherUnits(state, command.playerId, command.unitIds) as UnitState[];
      for (const unit of units) {
        if (!unitDefinition(unit.kind).weapon) continue;
        clearBuilderQueue(unit);
        unit.order.mode = "attack";
        unit.order.targetId = command.targetId;
        unit.order.goal = null;
        unit.order.nextRepathAt = 0;
        unit.path = [];
      }
      return { ok: true, applied: units.length };
    }
    case "hold": {
      const units = gatherUnits(state, command.playerId, command.unitIds) as UnitState[];
      for (const unit of units) {
        clearBuilderQueue(unit);
        stopUnit(unit);
        if (command.hold) {
          unit.order.mode = "hold";
        }
      }
      return { ok: true, applied: units.length };
    }
    case "stop": {
      const units = gatherUnits(state, command.playerId, command.unitIds) as UnitState[];
      for (const unit of units) {
        clearBuilderQueue(unit);
        stopUnit(unit);
      }
      return { ok: true, applied: units.length };
    }
    case "build": {
      const builders = gatherUnits(state, command.playerId, command.builderIds) as UnitState[];
      const def = buildingDefinition(command.buildingKind);
      player.credits -= def.cost;
      const building = createBuildingEntity(state, player.id, command.buildingKind, command.tileX, command.tileY);
      building.hp = building.maxHp * 0.12;
      building.buildProgress = 0;
      state.entities.push(building);
      for (const builder of builders) {
        if (!unitDefinition(builder.kind).builder) continue;
        assignBuilderJob(builder, { type: "build", targetId: building.id }, command.queue === true, state);
      }
      return { ok: true, applied: builders.length };
    }
    case "assist-build": {
      const builders = gatherUnits(state, command.playerId, command.builderIds) as UnitState[];
      const target = state.entities.find((entity) => entity.id === command.buildingId);
      if (!target) return { ok: false, error: "Invalid construction site." };
      let applied = 0;
      for (const builder of builders) {
        if (!unitDefinition(builder.kind).builder) continue;
        if (assignBuilderJob(builder, { type: "build", targetId: target.id }, command.queue === true, state)) applied += 1;
      }
      return { ok: true, applied };
    }
    case "cancel-build": {
      const target = state.entities.find((entity) => entity.id === command.buildingId);
      if (!target || target.category !== "building") return { ok: false, error: "Invalid construction site." };
      const def = buildingDefinition(target.kind);
      player.credits += def.cost * 0.5;
      state.entities = state.entities.filter((entity) => entity.id !== target.id);
      return { ok: true, applied: 1 };
    }
    case "repair": {
      const builders = gatherUnits(state, command.playerId, command.builderIds) as UnitState[];
      let applied = 0;
      for (const builder of builders) {
        if (!unitDefinition(builder.kind).builder) continue;
        if (assignBuilderJob(builder, { type: "repair", targetId: command.targetId }, command.queue === true, state)) {
          applied += 1;
        }
      }
      return { ok: true, applied };
    }
    case "produce": {
      const building = state.entities.find((entity) => entity.id === command.buildingId);
      if (!building || building.category !== "building") return { ok: false, error: "Invalid factory." };
      const def = unitDefinition(command.unitKind);
      player.credits -= def.cost;
      building.queue.push({ kind: command.unitKind, remaining: def.buildTime, total: def.buildTime });
      return { ok: true, applied: 1 };
    }
    case "cancel-production": {
      const building = state.entities.find((entity) => entity.id === command.buildingId);
      if (!building || building.category !== "building") return { ok: false, error: "Invalid factory." };
      const [item] = building.queue.splice(command.index, 1);
      if (item) player.credits += unitDefinition(item.kind).cost;
      return { ok: true, applied: item ? 1 : 0 };
    }
    case "upgrade": {
      const building = state.entities.find((entity) => entity.id === command.buildingId);
      if (!building || building.category !== "building") return { ok: false, error: "Invalid building." };
      const target = resolveUpgradeTarget(building, command.targetLevel);
      if (typeof target === "string") return { ok: false, error: target };
      player.credits -= target.entry.upgradeCost!;
      building.upgrade = {
        targetLevel: target.level,
        remaining: target.entry.upgradeTime!,
        total: target.entry.upgradeTime!,
        cost: target.entry.upgradeCost!
      };
      return { ok: true, applied: 1 };
    }
    case "cancel-upgrade": {
      const building = state.entities.find((entity) => entity.id === command.buildingId);
      if (!building || building.category !== "building" || !building.upgrade) {
        return { ok: false, error: "No upgrade in progress." };
      }
      // Cancelling returns the full reservation, exactly like cancelling a
      // unit mid-production.
      player.credits += building.upgrade.cost;
      building.upgrade = null;
      return { ok: true, applied: 1 };
    }
    case "set-rally": {
      const building = state.entities.find((entity) => entity.id === command.buildingId);
      if (!building || building.category !== "building") return { ok: false, error: "Invalid building." };
      building.rally = clampToMap(state, command.x, command.y);
      return { ok: true, applied: 1 };
    }
    default:
      return { ok: false, error: "Unknown command." };
  }
}

export function entityById(state: MatchState, id: number): EntityState | undefined {
  return state.entities.find((entity) => entity.id === id);
}

export function enqueueCommand(state: MatchState, command: Command): void {
  state.commandQueue.push(command);
}
