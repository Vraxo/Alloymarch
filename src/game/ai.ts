import { buildingDefinition, buildingLevel } from "../content/buildings";
import { unitDefinition } from "../content/units";
import { resolveUpgradeTarget, validateCommand } from "./commands";
import { nextRandom } from "./rng";
import { MAX_PRODUCTION_QUEUE } from "./constants";
import { isWorldPointVisible, computeTeamVisibility } from "./visibility";
import { isPlannedStructure } from "./construction";
import type {
  BotDifficulty,
  BuildingKind,
  BuildingState,
  Command,
  EntityState,
  MatchState,
  PlayerId,
  PlayerState,
  TeamId,
  UnitKind,
  UnitState,
  Vec2
} from "./types";

/**
 * Skirmish AI.
 *
 * The bot is just another player: it emits the same `Command` objects a human
 * sends, validated by the same rules. That keeps it honest, replayable, and
 * usable by both the browser host and the match server. It also only acts on
 * what its own team can see.
 */

export interface BotController {
  playerId: PlayerId;
  difficulty: BotDifficulty;
  nextThinkAt: number;
  reservedPools: Set<string>;
  lastAttackAt: number;
  attacking: boolean;
  defending: boolean;
  lastProductionAt: number;
}

interface BotTuning {
  thinkInterval: number;
  builders: number;
  extractors: number;
  waveValue: number;
  waveDelay: number;
  /** Seconds before the bot is willing to probe with a small force. */
  firstAttackAt: number;
  upgradeBudget: number;
  airFactoryAt: number;
  composition: UnitKind[];
}

const TUNING: Record<BotDifficulty, BotTuning> = {
  easy: {
    thinkInterval: 1.1,
    builders: 2,
    extractors: 2,
    waveValue: 1400,
    waveDelay: 26,
    firstAttackAt: 100,
    upgradeBudget: 2600,
    airFactoryAt: 9999,
    composition: ["tank", "tank", "hover-tank", "scout"]
  },
  normal: {
    thinkInterval: 0.65,
    builders: 3,
    extractors: 3,
    waveValue: 1800,
    waveDelay: 20,
    firstAttackAt: 75,
    upgradeBudget: 2200,
    airFactoryAt: 210,
    composition: ["tank", "hover-tank", "artillery", "tank", "heavy-tank", "missile-vehicle"]
  },
  hard: {
    thinkInterval: 0.45,
    builders: 4,
    extractors: 4,
    waveValue: 2400,
    waveDelay: 14,
    firstAttackAt: 55,
    upgradeBudget: 1700,
    airFactoryAt: 150,
    composition: ["tank", "heavy-tank", "hover-tank", "artillery", "laser-tank", "heavy-tank", "missile-vehicle"]
  }
};

export function createBot(playerId: PlayerId, difficulty: BotDifficulty): BotController {
  return {
    playerId,
    difficulty,
    nextThinkAt: 0,
    reservedPools: new Set<string>(),
    lastAttackAt: 0,
    attacking: false,
    defending: false,
    lastProductionAt: 0
  };
}

function botPlayer(state: MatchState, bot: BotController): PlayerState | undefined {
  return state.players.find((player) => player.id === bot.playerId && player.alive);
}

function ownEntities(state: MatchState, playerId: PlayerId): EntityState[] {
  return state.entities.filter((entity) => entity.ownerId === playerId);
}

function enemyTeamOf(state: MatchState, player: PlayerState): TeamId {
  const rival = state.players.find((entry) => entry.team !== player.team);
  return (rival?.team ?? (player.team === 0 ? 1 : 0)) as TeamId;
}

function commandCenterOf(entities: EntityState[], playerId: PlayerId): BuildingState | undefined {
  return entities.find(
    (entity): entity is BuildingState =>
      entity.category === "building" && entity.kind === "command-center" && entity.ownerId === playerId
  );
}

function buildingsOfKind(entities: EntityState[], playerId: PlayerId, kind: BuildingKind): BuildingState[] {
  return entities.filter(
    (entity): entity is BuildingState =>
      entity.category === "building" && entity.kind === kind && entity.ownerId === playerId
  );
}

function unitsOf(state: MatchState, playerId: PlayerId, filter: (unit: UnitState) => boolean): UnitState[] {
  return state.entities.filter(
    (entity): entity is UnitState => entity.category === "unit" && entity.ownerId === playerId && filter(entity)
  );
}

function isBuilder(unit: UnitState): boolean {
  return Boolean(unitDefinition(unit.kind).builder);
}

function idleBuilder(units: UnitState[]): UnitState | undefined {
  return units.find((unit) => isBuilder(unit) && (unit.order.mode === "idle" || unit.order.mode === "move"));
}

function tileAnchorFor(state: MatchState, point: Vec2, footprint: { w: number; h: number }): { tileX: number; tileY: number } {
  return {
    tileX: Math.round(point.x / state.map.tileSize - footprint.w / 2),
    tileY: Math.round(point.y / state.map.tileSize - footprint.h / 2)
  };
}

function candidateBuildAnchors(
  state: MatchState,
  base: Vec2,
  footprint: { w: number; h: number }
): { tileX: number; tileY: number }[] {
  const candidates: { tileX: number; tileY: number }[] = [];
  const distances = [260, 360, 470, 590, 720, 880];
  for (const distance of distances) {
    for (let step = 0; step < 12; step += 1) {
      const angle = (step / 12) * Math.PI * 2;
      const point = {
        x: base.x + Math.cos(angle) * distance,
        y: base.y + Math.sin(angle) * distance
      };
      candidates.push(tileAnchorFor(state, point, footprint));
    }
  }
  return candidates;
}

function tryBuildCommand(
  state: MatchState,
  player: PlayerState,
  builder: UnitState,
  kind: BuildingKind,
  anchors: { tileX: number; tileY: number }[]
): Command | null {
  for (const anchor of anchors) {
    const command: Command = {
      playerId: player.id,
      type: "build",
      builderIds: [builder.id],
      buildingKind: kind,
      tileX: anchor.tileX,
      tileY: anchor.tileY
    };
    if (!validateCommand(state, command)) return command;
  }
  return null;
}

function poolAnchors(state: MatchState, player: PlayerState, bot: BotController, entities: EntityState[]): { tileX: number; tileY: number }[] {
  const base = state.map.spawns[player.team] ?? { x: 0, y: 0 };
  const taken = new Set<string>();
  const tile = state.map.tileSize;
  for (const extractor of buildingsOfKind(entities, player.id, "extractor")) {
    const key = `${Math.floor(extractor.x / tile)},${Math.floor(extractor.y / tile)}`;
    taken.add(key);
  }
  return state.map.pools
    .filter((pool) => !bot.reservedPools.has(`${pool.x},${pool.y}`))
    .filter((pool) => !taken.has(`${pool.x},${pool.y}`))
    .map((pool) => ({ tileX: pool.x, tileY: pool.y }))
    .sort((a, b) => {
      const da = (a.tileX * tile - base.x) ** 2 + (a.tileY * tile - base.y) ** 2;
      const db = (b.tileX * tile - base.x) ** 2 + (b.tileY * tile - base.y) ** 2;
      return da - db;
    });
}

function nearestFreePool(
  state: MatchState,
  player: PlayerState,
  bot: BotController,
  entities: EntityState[]
): { tileX: number; tileY: number } | null {
  const anchors = poolAnchors(state, player, bot, entities);
  return anchors[0] ?? null;
}

function visibleEnemies(state: MatchState, player: PlayerState): EntityState[] {
  const visibility = computeTeamVisibility(state.map, state.entities, player.team);
  return state.entities.filter(
    (entity) =>
      entity.team !== player.team &&
      !isPlannedStructure(entity) &&
      isWorldPointVisible(visibility, state.map, entity.x, entity.y)
  );
}

function armyValue(units: UnitState[]): number {
  return units.reduce((total, unit) => total + unitDefinition(unit.kind).cost, 0);
}

function armyUnits(state: MatchState, playerId: PlayerId): UnitState[] {
  return unitsOf(state, playerId, (unit) => !isBuilder(unit) && unit.kind !== "scout");
}

function averagePoint(entities: EntityState[]): Vec2 {
  const point = entities.reduce(
    (sum, entity) => ({ x: sum.x + entity.x, y: sum.y + entity.y }),
    { x: 0, y: 0 }
  );
  const count = Math.max(1, entities.length);
  return { x: point.x / count, y: point.y / count };
}

/* ------------------------------------------------------------------ */
/* Main think                                                          */
/* ------------------------------------------------------------------ */

export function botCommands(state: MatchState, bot: BotController): Command[] {
  const player = botPlayer(state, bot);
  if (!player || state.phase !== "playing") return [];
  if (state.time < bot.nextThinkAt) return [];

  const tuning = TUNING[bot.difficulty];
  bot.nextThinkAt = state.time + tuning.thinkInterval;
  const commands: Command[] = [];
  const entities = ownEntities(state, player.id);
  const units = entities.filter((entity): entity is UnitState => entity.category === "unit");
  const buildings = entities.filter((entity): entity is BuildingState => entity.category === "building");
  const commandCenter = commandCenterOf(entities, player.id);
  const base = commandCenter ? { x: commandCenter.x, y: commandCenter.y } : state.map.spawns[player.team];
  const enemies = visibleEnemies(state, player);

  const builders = units.filter(isBuilder);
  const landFactories = buildingsOfKind(entities, player.id, "land-factory");
  const airFactories = buildingsOfKind(entities, player.id, "air-factory");
  const extractors = buildingsOfKind(entities, player.id, "extractor");
  const turrets = buildingsOfKind(entities, player.id, "turret");
  const aaTurrets = buildingsOfKind(entities, player.id, "aa-turret");
  const repairBays = buildingsOfKind(entities, player.id, "repair-bay");
  const laserDefenses = buildingsOfKind(entities, player.id, "laser-defense");
  const fabricators = buildingsOfKind(entities, player.id, "fabricator");

  /* ---------------- Production ---------------- */

  if (commandCenter?.built && commandCenter.queue.length === 0) {
    if (builders.length < tuning.builders && player.credits >= unitDefinition("builder").cost + 200) {
      commands.push({ playerId: player.id, type: "produce", buildingId: commandCenter.id, unitKind: "builder" });
    } else if (units.filter((unit) => unit.kind === "scout").length === 0) {
      commands.push({ playerId: player.id, type: "produce", buildingId: commandCenter.id, unitKind: "scout" });
    }
  }

  const hasEnemyAir = enemies.some(
    (entity) => entity.category === "unit" && unitDefinition(entity.kind).domain === "air"
  );
  // Expansion comes first: hold unit spending until income is growing.
  const expanding = extractors.length < Math.min(3, tuning.extractors);
  const shortOnBuilders = builders.length < tuning.builders;
  // Keep a small reserve only while the economy is coming online; otherwise
  // spend on the army. Overbuilding was starving production.
  const unitBudget = shortOnBuilders ? 600 : expanding ? 500 : 250;
  // Reserve expansion money only during the opening. Once the first attack
  // timer is up the bot spends on units; otherwise it never leaves its base.
  const expandReserve = extractors.length < tuning.extractors && state.time < tuning.firstAttackAt ? 800 : 0;

  const queuedUnits = (building: BuildingState): number => building.queue.length;

  const landFactory = landFactories.find((factory) => factory.built && !factory.upgrade);
  if (landFactory && queuedUnits(landFactory) === 0 && player.credits > unitBudget) {
    const level = buildingLevel(landFactory.kind, landFactory.level);
    const pool = tuning.composition.filter((kind) => level.produces?.includes(kind));
    const affordable = pool.filter(
      (kind) => player.credits - unitDefinition(kind).cost >= expandReserve
    );
    let pick = affordable[Math.floor((state.time / tuning.thinkInterval) % Math.max(1, affordable.length))] ?? null;
    if (hasEnemyAir && affordable.includes("missile-vehicle")) pick = "missile-vehicle";
    if (pick) {
      commands.push({ playerId: player.id, type: "produce", buildingId: landFactory.id, unitKind: pick });
    }
  }

  const airFactory = airFactories.find((factory) => factory.built && !factory.upgrade);
  if (airFactory && queuedUnits(airFactory) === 0 && player.credits > unitBudget + 700) {
    const level = buildingLevel(airFactory.kind, airFactory.level);
    const pick: UnitKind = hasEnemyAir && level.produces?.includes("interceptor")
      ? "interceptor"
      : level.produces?.includes("bomber") && player.credits > 2800
        ? "bomber"
        : "gunship";
    if (level.produces?.includes(pick) && player.credits >= unitDefinition(pick).cost) {
      commands.push({ playerId: player.id, type: "produce", buildingId: airFactory.id, unitKind: pick });
    }
  }

  if (commandCenter?.built && commandCenter.queue.length >= MAX_PRODUCTION_QUEUE) {
    // Defensive: nothing to do, queue is saturated.
  }

  /* ---------------- Construction ---------------- */

  const builder = idleBuilder(units);
  const incompleteSites = buildings.filter((building) => !building.built);
  if (builder && incompleteSites.length > 0) {
    const abandoned = incompleteSites.find(
      (site) =>
        site.buildProgress < 0.01 &&
        state.time - site.createdAt > 45 &&
        !units.some((unit) => unit.order.mode === "build" && unit.order.targetId === site.id)
    );
    if (abandoned) {
      commands.push({ playerId: player.id, type: "cancel-build", buildingId: abandoned.id });
    } else {
      const site = [...incompleteSites].sort((a, b) => b.buildProgress - a.buildProgress)[0];
      commands.push({ playerId: player.id, type: "assist-build", builderIds: [builder.id], buildingId: site.id });
    }
  } else if (builder && commandCenter) {
    let build: Command | null = null;

    if (landFactories.length === 0) {
      build = tryBuildCommand(
        state,
        player,
        builder,
        "land-factory",
        candidateBuildAnchors(state, base, buildingDefinition("land-factory").footprint)
      );
    }

    if (!build && extractors.length < Math.min(2, tuning.extractors) && player.credits >= 700) {
      const pool = nearestFreePool(state, player, bot, entities);
      if (pool) {
        build = tryBuildCommand(state, player, builder, "extractor", [pool]);
        if (build) bot.reservedPools.add(`${pool.tileX},${pool.tileY}`);
      }
    }

    if (!build && extractors.length < tuning.extractors && player.credits >= 800) {
      const pool = nearestFreePool(state, player, bot, entities);
      if (pool) {
        build = tryBuildCommand(state, player, builder, "extractor", [pool]);
        if (build) bot.reservedPools.add(`${pool.tileX},${pool.tileY}`);
      }
    }

    if (!build && turrets.length < 1 && player.credits > 1200 && state.time > 50) {
      const towardsEnemy = {
        x: base.x + (state.map.spawns[1].x - base.x) * 0.18,
        y: base.y + (state.map.spawns[1].y - base.y) * 0.18
      };
      build = tryBuildCommand(
        state,
        player,
        builder,
        "turret",
        candidateBuildAnchors(state, towardsEnemy, buildingDefinition("turret").footprint)
      );
    }

    if (!build && landFactories.length < 2 && state.time > 120 && player.credits > 2200) {
      build = tryBuildCommand(
        state,
        player,
        builder,
        "land-factory",
        candidateBuildAnchors(state, base, buildingDefinition("land-factory").footprint)
      );
    }

    if (!build && airFactories.length === 0 && state.time > tuning.airFactoryAt && player.credits > 2200) {
      build = tryBuildCommand(
        state,
        player,
        builder,
        "air-factory",
        candidateBuildAnchors(state, base, buildingDefinition("air-factory").footprint)
      );
    }

    if (!build && aaTurrets.length === 0 && (hasEnemyAir || state.time > 230) && player.credits > 1200) {
      build = tryBuildCommand(
        state,
        player,
        builder,
        "aa-turret",
        candidateBuildAnchors(state, base, buildingDefinition("aa-turret").footprint)
      );
    }

    if (!build && repairBays.length === 0 && state.time > 260 && player.credits > 1800) {
      build = tryBuildCommand(
        state,
        player,
        builder,
        "repair-bay",
        candidateBuildAnchors(state, base, buildingDefinition("repair-bay").footprint)
      );
    }

    if (!build && fabricators.length === 0 && extractors.length >= 3 && player.credits > 2600) {
      build = tryBuildCommand(
        state,
        player,
        builder,
        "fabricator",
        candidateBuildAnchors(state, base, buildingDefinition("fabricator").footprint)
      );
    }

    if (!build && laserDefenses.length === 0 && state.time > 240 && player.credits > 2000) {
      build = tryBuildCommand(
        state,
        player,
        builder,
        "laser-defense",
        candidateBuildAnchors(state, base, buildingDefinition("laser-defense").footprint)
      );
    }

    if (build) commands.push(build);
  }

  // Damaged structures get patched up by any idle engineer.
  if (builder) {
    const damaged = buildings
      .filter((building) => building.built && building.hp < building.maxHp * 0.65)
      .sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp)[0];
    if (damaged) {
      commands.push({ playerId: player.id, type: "repair", builderIds: [builder.id], targetId: damaged.id });
    }
  }

  /* ---------------- Upgrades ---------------- */

  if (player.credits > tuning.upgradeBudget) {
    const upgradeTarget = extractors
      .filter((extractor) => extractor.built && !extractor.upgrade && extractor.level < 3)
      .sort((a, b) => a.level - b.level)[0];
    if (upgradeTarget) {
      commands.push({ playerId: player.id, type: "upgrade", buildingId: upgradeTarget.id });
    } else {
      const factory = landFactories.find(
        (entry) => entry.built && !entry.upgrade && entry.level < buildingDefinition("land-factory").levels.length
      );
      if (factory && player.credits > tuning.upgradeBudget + 900) {
        commands.push({ playerId: player.id, type: "upgrade", buildingId: factory.id });
      }
    }
  }

  /* ---------------- Army ---------------- */

  const army = armyUnits(state, player.id);
  const armyCost = armyValue(army);
  const enemyTeam = enemyTeamOf(state, player);
  const enemyBase = state.map.spawns[enemyTeam] ?? state.map.spawns[1];
  const ownBase = base;

  const threats = enemies.filter(
    (entity) => Math.hypot(entity.x - ownBase.x, entity.y - ownBase.y) < 1500
  );

  if (army.length > 0) {
    if (threats.length > 0) {
      const point = averagePoint(threats);
      commands.push({
        playerId: player.id,
        type: "move",
        unitIds: army.map((unit) => unit.id),
        x: point.x,
        y: point.y,
        attackMove: true
      });
      bot.defending = true;
      bot.attacking = false;
    } else if (
      (armyCost >= tuning.waveValue ||
        (!bot.attacking && state.time >= tuning.firstAttackAt && army.length >= 2)) &&
      state.time - bot.lastAttackAt > tuning.waveDelay
    ) {
      commands.push({
        playerId: player.id,
        type: "move",
        unitIds: army.map((unit) => unit.id),
        x: enemyBase.x,
        y: enemyBase.y,
        attackMove: true
      });
      bot.attacking = true;
      bot.defending = false;
      // Slight jitter keeps mirrored bots from deadlocking into identical waves.
      bot.lastAttackAt = state.time + nextRandom(state) * 4;
    } else if (army.some((unit) => unit.order.mode === "idle")) {
      // While a push is being rebuilt, reinforcements wait at home instead of
      // feeding the enemy defences one unit at a time.
      const advance = bot.attacking ? 0.06 : 0.22;
      const rally = {
        x: ownBase.x + (enemyBase.x - ownBase.x) * advance,
        y: ownBase.y + (enemyBase.y - ownBase.y) * advance
      };
      const idleArmy = army.filter((unit) => unit.order.mode === "idle");
      commands.push({
        playerId: player.id,
        type: "move",
        unitIds: idleArmy.map((unit) => unit.id),
        x: rally.x,
        y: rally.y,
        attackMove: true
      });
    }
  }

  const scouts = unitsOf(state, player.id, (unit) => unit.kind === "scout");
  for (const scout of scouts) {
    if (scout.order.mode !== "idle") continue;
    commands.push({
      playerId: player.id,
      type: "move",
      unitIds: [scout.id],
      x: enemyBase.x + 400,
      y: enemyBase.y + 400,
      attackMove: true
    });
  }

  // Sell nothing, but keep rally points at the staging area for new units.
  for (const factory of [...landFactories, ...airFactories]) {
    if (!factory.built) continue;
    const level = buildingLevel(factory.kind, factory.level);
    if (!level.produces?.length) continue;
    if (!factory.rally) {
      const rally = {
        x: ownBase.x + (enemyBase.x - ownBase.x) * 0.18,
        y: ownBase.y + (enemyBase.y - ownBase.y) * 0.18
      };
      commands.push({
        playerId: player.id,
        type: "set-rally",
        buildingId: factory.id,
        x: rally.x,
        y: rally.y
      });
    }
  }

  return acceptedCommands(state, player, commands);
}

/**
 * The think pass may propose several spending orders against the same balance
 * (a unit, a structure and an upgrade all affordable on their own). Run them
 * through the shared validator with a provisional balance so only orders that
 * will still be valid when the queue drains are emitted — otherwise every
 * batch double-spend resurfaces as a `command-rejected` event.
 */
function acceptedCommands(state: MatchState, player: PlayerState, commands: Command[]): Command[] {
  const baseCredits = player.credits;
  const accepted: Command[] = [];
  let reserved = 0;
  try {
    for (const command of commands) {
      player.credits = baseCredits - reserved;
      if (validateCommand(state, command)) continue;
      reserved += reservedSpend(state, command);
      accepted.push(command);
    }
  } finally {
    player.credits = baseCredits;
  }
  return accepted;
}

function reservedSpend(state: MatchState, command: Command): number {
  switch (command.type) {
    case "build":
      return buildingDefinition(command.buildingKind).cost;
    case "produce":
      return unitDefinition(command.unitKind).cost;
    case "upgrade": {
      const building = state.entities.find((entity) => entity.id === command.buildingId);
      if (!building || building.category !== "building") return 0;
      const target = resolveUpgradeTarget(building, command.targetLevel);
      return typeof target === "string" ? 0 : target.entry.upgradeCost ?? 0;
    }
    default:
      return 0;
  }
}

/** Convenience for headless harnesses and the local browser host. */
export function thinkAndEnqueue(state: MatchState, bot: BotController): number {
  const commands = botCommands(state, bot);
  for (const command of commands) {
    state.commandQueue.push({ ...command, tick: state.tick + 1 });
  }
  return commands.length;
}
