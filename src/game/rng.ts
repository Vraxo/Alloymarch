import type { MatchState } from "./types";

/**
 * Deterministic PRNG for simulation decisions. Callers own the state so a
 * match can be replayed exactly from its seed and command log.
 */
export interface RngState {
  seed: number;
}

export function nextRandom(state: RngState): number {
  let value = (state.seed = (state.seed + 0x6d2b79f5) >>> 0);
  value = Math.imul(value ^ (value >>> 15), value | 1);
  value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
  return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
}

export function randomRange(state: RngState, min: number, max: number): number {
  return min + nextRandom(state) * (max - min);
}

export function randomInt(state: RngState, maxExclusive: number): number {
  return Math.floor(nextRandom(state) * maxExclusive);
}

export function pickOne<T>(state: RngState, values: readonly T[]): T {
  return values[Math.min(values.length - 1, randomInt(state, values.length))];
}

/** Hash used by deterministic-replay tests and multiplayer desync reporting. */
export function hashMatch(state: MatchState): string {
  let hash = 0x811c9dc5;
  const mix = (value: number): void => {
    hash ^= value >>> 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  };

  mix(state.tick);
  mix(Math.round(state.time * 1000));
  mix(state.players.length);
  for (const player of state.players) {
    mix(Math.round(player.credits * 32));
    mix(player.alive ? 1 : 0);
    mix(player.stats.unitsBuilt);
    mix(player.stats.kills);
  }

  for (const entity of state.entities) {
    mix(entity.id);
    mix(Math.round(entity.hp * 8));
    mix(Math.round(entity.x * 4));
    mix(Math.round(entity.y * 4));
    mix(entity.category === "unit" ? Math.round(entity.cooldown * 100) : entity.level);
    mix(entity.category === "building" ? entity.queue.length : entity.order.mode.length);
  }

  for (const projectile of state.projectiles) {
    mix(projectile.id);
    mix(Math.round(projectile.x * 4));
    mix(Math.round(projectile.y * 4));
  }

  return hash.toString(16).padStart(8, "0");
}
