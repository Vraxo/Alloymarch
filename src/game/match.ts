import { buildingDefinition } from "../content/buildings";
import { directionOf, spreadAngle } from "../engine/math";
import { applyCommand } from "./commands";
import { compactEntities, createSimContext } from "./context";
import { MAX_MATCH_SECONDS, SIM_DT, STARTING_CREDITS } from "./constants";
import { createMap } from "./map";
import { createNavGrid, isBlocked, type NavGrid } from "./pathfinding";
import {
  createBuildingEntity,
  createUnitEntity,
  updateEconomy,
  updateStructures
} from "./structures";
import { updateLaserDefenses, updateProjectiles } from "./combat";
import { applySeparation } from "./movement";
import { updateUnits } from "./units";
import { computeTeamVisibility, mergeVisibility } from "./visibility";
import { normalizeFogMode, type FogMode } from "./fog";
import type {
  BotDifficulty,
  MatchMap,
  MatchPhase,
  MatchState,
  PlayerState,
  SimEvent,
  TeamId,
  UnitKind,
  Vec2
} from "./types";

/**
 * Match lifecycle: creation, fixed-step advancement and elimination.
 *
 * A `Match` bundles the serialisable state with its navigation grid and path
 * cache. Hosts (browser, server, tests) own the clock; this module owns the
 * rules of a tick.
 */

export interface MatchPlayerOptions {
  name: string;
  team?: TeamId;
  isBot?: boolean;
  difficulty?: BotDifficulty;
  incomeMultiplier?: number;
  /**
   * Deployment slot on the map. Two players on one team should sit on opposite
   * slots; omitting it falls back to the team's first slot.
   */
  spawnSlot?: number;
}

export interface MatchOptions {
  seed?: number;
  mapId?: string;
  players: MatchPlayerOptions[];
  startingCredits?: number;
  /** Per-match fog setting. Defaults to line of sight. */
  fogMode?: FogMode;
}

export interface Match {
  state: MatchState;
  nav: NavGrid;
}

const STARTING_UNITS: UnitKind[] = ["builder", "builder", "scout"];

export function createMatch(options: MatchOptions): Match {
  const seed = (options.seed ?? (Date.now() & 0x7fffffff)) >>> 0;
  const map = createMap(seed, options.mapId);
  const startingCredits = options.startingCredits ?? STARTING_CREDITS;
  const fogMode = normalizeFogMode(options.fogMode);
  const fogCellCount = map.width * map.height;

  const players: PlayerState[] = options.players.map((entry, index) => ({
    id: index,
    team: entry.team ?? ((index % 2) as TeamId),
    name: entry.name.slice(0, 24) || `Player ${index + 1}`,
    credits: startingCredits,
    income: 0,
    alive: true,
    isBot: Boolean(entry.isBot),
    difficulty: entry.difficulty ?? null,
    spawnSlot: entry.spawnSlot ?? null,
    incomeMultiplier: entry.incomeMultiplier ?? 1,
    stats: {
      unitsBuilt: 0,
      unitsLost: 0,
      kills: 0,
      creditsEarned: 0,
      buildingsBuilt: 0,
      buildingsLost: 0
    }
  }));

  const state: MatchState = {
    tick: 0,
    time: 0,
    seed,
    rngState: seed,
    map,
    players,
    entities: [],
    projectiles: [],
    effects: [],
    events: [],
    fogMode,
    fogMemory: [new Uint8Array(fogCellCount), new Uint8Array(fogCellCount)],
    commandQueue: [],
    nextId: 1,
    phase: "playing",
    winnerTeam: null,
    endedAt: null,
    counts: { entities: 0, projectiles: 0 }
  };

  placeStartingBases(state);
  const nav = createNavGrid(map);

  // Build the navigation grid once so starting units spawn on open ground.
  const context = createSimContext(state, nav);
  placeStartingUnits(state, nav, context);
  seedFogMemory(state);
  state.events = [];
  state.counts = { entities: state.entities.length, projectiles: 0 };
  return { state, nav };
}

/**
 * Where a player's command centre goes. An explicit `spawnSlot` wins so two
 * allies can hold two real corners; otherwise the team's first slot is used and
 * a second player on that team is offset beside it.
 */
function basePosition(map: MatchMap, team: TeamId, indexOnTeam: number, spawnSlot?: number): Vec2 {
  if (spawnSlot !== undefined && map.spawns[spawnSlot]) return map.spawns[spawnSlot];
  const spawn = map.spawns[team] ?? map.spawns[0];
  if (indexOnTeam === 0) return spawn;
  // Four pads, spaced evenly round the spawn. `directionOf` keeps the unit
  // vector in one place rather than re-deriving cos/sin of a manual turn.
  const offset = directionOf(spreadAngle(indexOnTeam, 4));
  return {
    x: spawn.x + offset.x * 420,
    y: spawn.y + offset.y * 420
  };
}

function placeStartingBases(state: MatchState): void {
  const teamCounts = new Map<TeamId, number>();
  for (const player of state.players) {
    const indexOnTeam = teamCounts.get(player.team) ?? 0;
    teamCounts.set(player.team, indexOnTeam + 1);
    const base = basePosition(state.map, player.team, indexOnTeam, player.spawnSlot ?? undefined);
    const def = buildingDefinition("command-center");
    const anchor = findBuildingAnchor(state, base, def.footprint.w, def.footprint.h);
    if (!anchor) continue;
    const building = createBuildingEntity(state, player.id, "command-center", anchor.x, anchor.y);
    building.built = true;
    building.buildProgress = 1;
    building.hp = building.maxHp;
    state.entities.push(building);
    player.stats.buildingsBuilt += 1;
  }
}

function findBuildingAnchor(
  state: MatchState,
  point: Vec2,
  width: number,
  height: number
): { x: number; y: number } | null {
  const map = state.map;
  const origin = {
    x: Math.floor(point.x / map.tileSize) - Math.floor(width / 2),
    y: Math.floor(point.y / map.tileSize) - Math.floor(height / 2)
  };
  for (let radius = 0; radius < 12; radius += 1) {
    for (let dy = -radius; dy <= radius; dy += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
        const tileX = origin.x + dx;
        const tileY = origin.y + dy;
        if (canPlaceFootprint(state.map, tileX, tileY, width, height)) return { x: tileX, y: tileY };
      }
    }
  }
  return null;
}

function canPlaceFootprint(map: MatchMap, tileX: number, tileY: number, width: number, height: number): boolean {
  if (tileX < 1 || tileY < 1 || tileX + width > map.width - 1 || tileY + height > map.height - 1) return false;
  for (let ty = 0; ty < height; ty += 1) {
    for (let tx = 0; tx < width; tx += 1) {
      const terrain = map.terrain[(tileY + ty) * map.width + (tileX + tx)];
      if (terrain !== 0 && terrain !== 2) return false;
    }
  }
  return true;
}

function placeStartingUnits(state: MatchState, nav: NavGrid, context: ReturnType<typeof createSimContext>): void {
  for (const player of state.players) {
    const commandCenter = state.entities.find(
      (entity) => entity.ownerId === player.id && entity.category === "building" && entity.kind === "command-center"
    );
    if (!commandCenter) continue;
    STARTING_UNITS.forEach((kind, index) => {
      const offset = directionOf(
        spreadAngle(index, STARTING_UNITS.length, player.team === 1 ? Math.PI : 0)
      );
      const distance = commandCenter.radius + 150;
      const desired = {
        x: commandCenter.x + offset.x * distance,
        y: commandCenter.y + offset.y * distance
      };
      const tile = {
        x: Math.min(state.map.width - 3, Math.max(2, Math.floor(desired.x / state.map.tileSize))),
        y: Math.min(state.map.height - 3, Math.max(2, Math.floor(desired.y / state.map.tileSize)))
      };
      let point = desired;
      for (let attempt = 0; attempt < 60; attempt += 1) {
        const tx = tile.x + ((attempt % 7) - 3);
        const ty = tile.y + (Math.floor(attempt / 7) - 3);
        if (!isBlocked(nav, tx, ty)) {
          point = {
            x: (tx + 0.5) * state.map.tileSize,
            y: (ty + 0.5) * state.map.tileSize
          };
          break;
        }
      }
      const unit = createUnitEntity(state, player.id, kind, point.x, point.y);
      state.entities.push(unit);
      context.byId.set(unit.id, unit);
      player.stats.unitsBuilt += 1;
    });
  }
}

/* ------------------------------------------------------------------ */
/* Tick                                                                */
/* ------------------------------------------------------------------ */

function drainCommands(state: MatchState): void {
  if (state.commandQueue.length === 0) return;
  const pending = state.commandQueue;
  state.commandQueue = [];
  for (const command of pending) {
    const applyAt = command.tick ?? state.tick;
    if (applyAt > state.tick) {
      state.commandQueue.push(command);
      continue;
    }
    const result = applyCommand(state, command);
    if (!result.ok) {
      state.events.push({
        type: "command-rejected",
        ownerId: command.playerId,
        message: result.error
      });
    }
  }
}

function seedFogMemory(state: MatchState): void {
  if (state.fogMode !== "basic") return;
  for (const team of [0, 1] as TeamId[]) {
    mergeVisibility(state.fogMemory[team], computeTeamVisibility(state.map, state.entities, team));
  }
}

export function stepMatch(match: Match, dt = SIM_DT): SimEvent[] {
  const state = match.state;
  if (state.phase !== "playing") {
    state.events = [];
    return [];
  }

  state.tick += 1;
  state.time += dt;
  state.events = [];

  drainCommands(state);

  const ctx = createSimContext(state, match.nav);
  updateEconomy(ctx, dt);
  updateStructures(ctx, dt);
  updateLaserDefenses(ctx, dt);
  updateUnits(ctx, dt);
  applySeparation(ctx, dt);
  updateProjectiles(ctx, dt);
  updateEffects(state, dt);
  checkEliminations(state);
  checkVictory(state);
  updateCounts(state);
  compactEntities(ctx);
  if (state.fogMode === "basic") {
    // Sight at the start of the tick is enough for memory: a unit moving into
    // a new tile records it on the next 30 Hz step, long before a 15 Hz
    // snapshot is sent.
    mergeVisibility(state.fogMemory[0], ctx.visibility[0]);
    mergeVisibility(state.fogMemory[1], ctx.visibility[1]);
  }

  const events = state.events;
  state.events = [];
  return events;
}

function updateEffects(state: MatchState, dt: number): void {
  if (state.effects.length === 0) return;
  const effects = state.effects;
  const remaining = [];
  for (const effect of effects) {
    effect.ttl -= dt;
    if (effect.ttl > 0) remaining.push(effect);
  }
  state.effects = remaining;
}

function checkEliminations(state: MatchState): void {
  // A commander is defeated when every structure is gone: leftover vehicles can
  // still fight, but they cannot rebuild an army. This keeps matches decisive.
  const counts = new Map<number, number>();
  for (const entity of state.entities) {
    if (entity.category !== "building") continue;
    counts.set(entity.ownerId, (counts.get(entity.ownerId) ?? 0) + 1);
  }
  for (const player of state.players) {
    if (!player.alive) continue;
    if ((counts.get(player.id) ?? 0) > 0) continue;
    player.alive = false;
    player.income = 0;
    state.events.push({
      type: "player-eliminated",
      ownerId: player.id,
      team: player.team,
      message: `${player.name} has been eliminated.`
    });
  }
}

function checkVictory(state: MatchState): void {
  if (state.phase !== "playing") return;
  const aliveTeams = new Set<TeamId>();
  for (const player of state.players) if (player.alive) aliveTeams.add(player.team);

  if (aliveTeams.size <= 1) {
    finishMatch(state, aliveTeams.size === 1 ? [...aliveTeams][0] : null);
    return;
  }

  if (state.time >= MAX_MATCH_SECONDS) {
    finishMatch(state, null);
  }
}

function finishMatch(state: MatchState, winnerTeam: TeamId | null): void {
  state.phase = ("finished" as MatchPhase);
  state.winnerTeam = winnerTeam;
  state.endedAt = state.time;
  state.events.push({
    type: "match-ended",
    team: winnerTeam ?? undefined,
    message: winnerTeam === null ? "The match ended in a draw." : `Team ${winnerTeam + 1} wins.`
  });
}

function updateCounts(state: MatchState): void {
  state.counts = { entities: state.entities.length, projectiles: state.projectiles.length };
}
