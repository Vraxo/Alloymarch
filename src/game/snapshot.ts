import { computeTeamVisibility, isWorldPointVisible } from "./visibility";
import type { EntityState, MatchSnapshot, SimEvent, TeamId } from "./types";

/**
 * Build a per-team view of the match. Enemy units and projectiles are only
 * included while visible, so the wire format cannot leak positions through the
 * fog of war. Enemy economy is hidden as well.
 *
 * Buildings that the viewer has explored but cannot currently see are dropped
 * from the snapshot; the client keeps its own memory of last-known structures.
 */
export function createSnapshot(state: import("./types").MatchState, viewerTeam: TeamId | null, events: SimEvent[] = state.events): MatchSnapshot {
  const visibility =
    viewerTeam === null ? null : computeTeamVisibility(state.map, state.entities, viewerTeam);

  const entities: EntityState[] = [];
  for (const entity of state.entities) {
    if (viewerTeam !== null && entity.team !== viewerTeam) {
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
    players: state.players.map((player) => ({
      id: player.id,
      team: player.team,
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
