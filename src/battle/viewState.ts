import { DEFAULT_FOG_MODE, type FogMode } from "../game/fog";
import { computeTeamVisibility, VISIBLE } from "../game/visibility";
import { worldToTile } from "../game/map";
import type {
  Effect,
  EntityState,
  MatchMap,
  MatchPhase,
  MatchSnapshot,
  PlayerStats,
  Projectile,
  SimEvent,
  TeamId
} from "../game/types";

/**
 * Client-side match view.
 *
 * Both hosts feed the same shape here: local skirmish produces a filtered
 * snapshot each tick, and the multiplayer server sends snapshots at 15 Hz. The
 * renderer never touches simulation state directly.
 */

export interface ViewPlayer {
  id: number;
  team: TeamId;
  /** Deployment pad, which decides this commander's colour on the field. */
  spawnSlot: number;
  name: string;
  credits: number;
  income: number;
  alive: boolean;
  isBot: boolean;
  stats: PlayerStats;
}

export interface MatchView {
  map: MatchMap;
  viewerTeam: TeamId;
  viewerPlayerId: number;
  /** Per-match fog setting echoed by the server's snapshots. */
  fogMode: FogMode;
  tick: number;
  time: number;
  phase: MatchPhase;
  winnerTeam: TeamId | null;
  players: ViewPlayer[];
  entities: Map<number, EntityState>;
  /** Enemy structures remembered from earlier scouting. */
  knownBuildings: Map<number, { entity: EntityState; lastSeen: number }>;
  projectiles: Projectile[];
  effects: Effect[];
  events: SimEvent[];
  visible: Uint8Array;
  explored: Uint8Array;
  fogDirty: boolean;
  lastSnapshotAt: number;
}

export function createView(map: MatchMap, viewerTeam: TeamId, viewerPlayerId: number): MatchView {
  return {
    map,
    viewerTeam,
    viewerPlayerId,
    fogMode: DEFAULT_FOG_MODE,
    tick: 0,
    time: 0,
    phase: "playing",
    winnerTeam: null,
    players: [],
    entities: new Map(),
    knownBuildings: new Map(),
    projectiles: [],
    effects: [],
    events: [],
    visible: new Uint8Array(map.width * map.height),
    explored: new Uint8Array(map.width * map.height),
    fogDirty: true,
    lastSnapshotAt: 0
  };
}

export function applySnapshot(view: MatchView, snapshot: MatchSnapshot, explicitEvents?: SimEvent[]): SimEvent[] {
  view.fogMode = snapshot.fogMode ?? DEFAULT_FOG_MODE;
  view.tick = snapshot.tick;
  view.time = snapshot.time;
  view.phase = snapshot.phase;
  view.winnerTeam = snapshot.winnerTeam;
  view.players = snapshot.players.map((player) => ({ ...player, stats: { ...player.stats } }));
  view.projectiles = snapshot.projectiles;
  view.effects = snapshot.effects;
  const events = explicitEvents ?? snapshot.events;
  view.events = events;

  const incoming = new Map<number, EntityState>();
  for (const entity of snapshot.entities) incoming.set(entity.id, entity);

  // Remove own/allied entities that disappeared, and enemy units that are no
  // longer visible. Enemy structures become "last known" memory instead.
  for (const [id, entity] of [...view.entities]) {
    if (incoming.has(id)) continue;
    if (entity.team === view.viewerTeam) {
      view.entities.delete(id);
    } else if (entity.category === "building") {
      view.knownBuildings.set(id, { entity, lastSeen: view.time });
      view.entities.delete(id);
    } else {
      view.entities.delete(id);
    }
  }

  for (const entity of snapshot.entities) {
    view.entities.set(entity.id, entity);
    if (entity.team !== view.viewerTeam && entity.category === "building") {
      view.knownBuildings.set(entity.id, { entity, lastSeen: view.time });
    }
  }

  for (const event of events) {
    if (event.type === "entity-destroyed" && event.kind) {
      const destroyed = view.knownBuildings.get(
        [...view.knownBuildings.values()].find(
          (entry) => entry.entity.kind === event.kind && Math.hypot(entry.entity.x - (event.x ?? 0), entry.entity.y - (event.y ?? 0)) < 8
        )?.entity.id ?? -1
      );
      if (destroyed) view.knownBuildings.delete(destroyed.entity.id);
    }
  }

  updateFog(view);
  return events;
}

export function updateFog(view: MatchView): void {
  if (view.fogMode === "none") {
    view.visible.fill(VISIBLE);
    view.explored.fill(1);
    view.fogDirty = true;
    return;
  }

  const own: EntityState[] = [];
  for (const entity of view.entities.values()) {
    if (entity.team === view.viewerTeam) own.push(entity);
  }
  const visibility = computeTeamVisibility(view.map, own, view.viewerTeam);

  for (let index = 0; index < visibility.length; index += 1) {
    if (visibility[index] === VISIBLE) view.explored[index] = 1;
  }

  if (view.fogMode === "basic") {
    // Basic fog is shroud-only: explored ground stays clear, and enemy
    // movement there is part of the snapshot from the server as well.
    for (let index = 0; index < visibility.length; index += 1) {
      view.visible[index] = view.explored[index] === 1 ? VISIBLE : 0;
    }
  } else {
    view.visible = visibility;
  }
  view.fogDirty = true;
}

export function isVisible(view: MatchView, entity: EntityState): boolean {
  if (entity.team === view.viewerTeam) return true;
  const tile = worldToTile(view.map, entity.x, entity.y);
  if (tile.x < 0 || tile.y < 0 || tile.x >= view.map.width || tile.y >= view.map.height) return false;
  return view.visible[tile.y * view.map.width + tile.x] === 2;
}

export function ownEntities(view: MatchView): EntityState[] {
  return [...view.entities.values()].filter((entity) => entity.team === view.viewerTeam);
}

/** Resolve a selected id against live entities and last-known enemy structures. */
export function entityForSelection(view: MatchView, id: number): EntityState | undefined {
  return view.entities.get(id) ?? view.knownBuildings.get(id)?.entity;
}

export function selectedEntities(view: MatchView, selection: Set<number>): EntityState[] {
  const result: EntityState[] = [];
  for (const id of selection) {
    const entity = view.entities.get(id);
    if (entity && entity.team === view.viewerTeam) result.push(entity);
  }
  return result;
}

export function commandCenter(view: MatchView): EntityState | undefined {
  return ownEntities(view).find((entity) => entity.kind === "command-center");
}

export function enemyPlayers(view: MatchView): ViewPlayer[] {
  return view.players.filter((player) => player.team !== view.viewerTeam);
}

export function playerTeamOf(view: MatchView, playerId: number): TeamId {
  return view.players.find((player) => player.id === playerId)?.team ?? 0;
}

export function visibleRenderableBuildings(view: MatchView): EntityState[] {
  const merged: EntityState[] = [];
  const seen = new Set<number>();
  for (const entity of view.entities.values()) {
    if (entity.category !== "building") continue;
    merged.push(entity);
    seen.add(entity.id);
  }
  for (const [id, entry] of view.knownBuildings) {
    if (seen.has(id)) continue;
    merged.push(entry.entity);
  }
  return merged;
}

/** Merge known-but-hidden buildings into the render list for the current view. */
export function renderableEntities(view: MatchView): EntityState[] {
  const list: EntityState[] = [];
  const seen = new Set<number>();
  for (const entity of view.entities.values()) {
    if (entity.team !== view.viewerTeam && !isVisible(view, entity)) continue;
    list.push(entity);
    seen.add(entity.id);
  }
  for (const [id, entry] of view.knownBuildings) {
    if (seen.has(id)) continue;
    list.push(entry.entity);
  }
  return list;
}
