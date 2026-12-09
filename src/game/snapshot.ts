import { isPlannedStructure } from "./construction";
import { computeTeamVisibility, fullVisibility, isWorldPointVisible } from "./visibility";
import type { EntityState, MatchSnapshot, MatchState, SimEvent, TeamId } from "./types";

/**
 * The visibility grid that the server may use for this viewer. This is the
 * single enforcement point for the per-match fog setting:
 *
 * - `los` recomputes live sight each snapshot.
 * - `basic` uses the team's permanent explored grid.
 * - `none` sends a fully visible grid, so every entity is included.
 */
function snapshotVisibility(state: MatchState, viewerTeam: TeamId): Uint8Array {
  if (state.fogMode === "none") return fullVisibility(state.map);
  if (state.fogMode === "basic") return state.fogMemory[viewerTeam];
  return computeTeamVisibility(state.map, state.entities, viewerTeam);
}

/**
 * Build a per-team view of the match. The wire format cannot leak positions
 * through the active fog setting: line of sight uses live sight, basic uses
 * explored ground, and no fog is fully visible. Enemy economy stays hidden in
 * every mode.
 *
 * Under line of sight, buildings that the viewer has explored but cannot
 * currently see are dropped; the client keeps its own memory of last-known
 * structures. Basic and no-fog snapshots include them directly.
 */
export function createSnapshot(state: MatchState, viewerTeam: TeamId | null, events: SimEvent[] = state.events): MatchSnapshot {
  const visibility = viewerTeam === null ? null : snapshotVisibility(state, viewerTeam);

  const entities: EntityState[] = [];
  for (const entity of state.entities) {
    if (viewerTeam !== null && entity.team !== viewerTeam) {
      // A queued blueprint is not a real object yet and must not leak to the
      // opponent, not even under no-fog matches.
      if (isPlannedStructure(entity)) continue;
      if (!visibility || !isWorldPointVisible(visibility, state.map, entity.x, entity.y)) continue;
    }
    entities.push(cloneEntity(entity));
  }

  const projectiles =
    viewerTeam === null
      ? state.projectiles.map((projectile) => ({ ...projectile }))
      : state.projectiles
          .filter(
            (projectile) =>
              projectile.team === viewerTeam ||
              (visibility !== null && isWorldPointVisible(visibility, state.map, projectile.x, projectile.y))
          )
          .map((projectile) => ({ ...projectile }));

  const effects = state.effects
    .filter(
      (effect) =>
        viewerTeam === null ||
        effect.team === viewerTeam ||
        (visibility !== null && isWorldPointVisible(visibility, state.map, effect.x, effect.y))
    )
    .map((effect) => ({ ...effect }));

  return {
    tick: state.tick,
    time: state.time,
    phase: state.phase,
    winnerTeam: state.winnerTeam,
    viewerTeam,
    fogMode: state.fogMode,
    players: state.players.map((player) => ({
      id: player.id,
      team: player.team,
      spawnSlot: player.spawnSlot ?? player.id,
      name: player.name,
      credits: viewerTeam === null || player.team === viewerTeam ? player.credits : 0,
      income: viewerTeam === null || player.team === viewerTeam ? player.income : 0,
      alive: player.alive,
      isBot: player.isBot,
      stats: { ...player.stats }
    })),
    entities,
    projectiles,
    effects,
    events,
    counts: { ...state.counts }
  };
}

function cloneEntity(entity: EntityState): EntityState {
  if (entity.category === "unit") {
    return {
      ...entity,
      order: { ...entity.order, goal: entity.order.goal ? { ...entity.order.goal } : null },
      jobQueue: entity.jobQueue.map((job) => ({ ...job })),
      path: []
    };
  }
  return {
    ...entity,
    footprint: { ...entity.footprint },
    queue: entity.queue.map((item) => ({ ...item })),
    upgrade: entity.upgrade ? { ...entity.upgrade } : null,
    rally: entity.rally ? { ...entity.rally } : null
  };
}
