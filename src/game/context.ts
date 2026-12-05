import { rebuildNavGrid, type NavGrid } from "./pathfinding";
import { computeTeamVisibility } from "./visibility";
import type { EntityState, MatchState, PlayerId, PlayerState } from "./types";

export interface SimContext {
  state: MatchState;
  nav: NavGrid;
  byId: Map<number, EntityState>;
  /** Visibility grids indexed by team. */
  visibility: Uint8Array[];
  removed: Set<number>;
}

export function createSimContext(state: MatchState, nav: NavGrid): SimContext {
  rebuildNavGrid(nav, state.entities);
  const byId = new Map<number, EntityState>();
  for (const entity of state.entities) byId.set(entity.id, entity);
  return {
    state,
    nav,
    byId,
    visibility: [computeTeamVisibility(state.map, state.entities, 0), computeTeamVisibility(state.map, state.entities, 1)],
    removed: new Set()
  };
}

export function compactEntities(ctx: SimContext): void {
  if (ctx.removed.size === 0) return;
  ctx.state.entities = ctx.state.entities.filter((entity) => !ctx.removed.has(entity.id));
  ctx.removed.clear();
}

export function playerById(state: MatchState, id: PlayerId): PlayerState | undefined {
  return state.players.find((player) => player.id === id);
}

export function entitiesOfPlayer(state: MatchState, playerId: PlayerId): EntityState[] {
  return state.entities.filter((entity) => entity.ownerId === playerId);
}

export function countPlayerEntities(state: MatchState, playerId: PlayerId): number {
  let count = 0;
  for (const entity of state.entities) if (entity.ownerId === playerId) count += 1;
  return count;
}
