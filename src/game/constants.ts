import type { ArmorClass, DamageType } from "./types";

/** Fixed simulation rate. Server, browser and tests all advance at this step. */
export const SIM_HZ = 30;
export const SIM_DT = 1 / SIM_HZ;

/** Snapshot cadence used by the authoritative server (15 Hz). */
export const SNAPSHOT_HZ = 15;

export const STARTING_CREDITS = 3500;
export const MAX_ENTITIES_PER_PLAYER = 240;
export const MAX_PRODUCTION_QUEUE = 6;
export const MAX_BUILDER_QUEUE = 8;
export const MAX_SELECTION = 64;

/** Units pushed closer than this feel a soft separation force. */
export const SEPARATION_STRENGTH = 26;
export const SEPARATION_SLACK = 4;

/** Buildings may be placed within this distance of any friendly structure. */
export const BUILD_RADIUS = 1450;

/** How long the client and server keep one-shot visual effects. */
export const EFFECT_TTL: Record<string, number> = {
  muzzle: 0.08,
  impact: 0.22,
  burst: 0.3,
  explosion: 0.55,
  beam: 0.16,
  intercept: 0.24,
  build: 0.2,
  death: 0.7,
  repair: 0.25,
  flame: 0.22,
  // Corpses linger: long enough to read as a battlefield, short enough that
  // the ground does not fill with permanent clutter.
  wreck: 9
};

/**
 * Weapon class versus armour class. This is the whole damage model: cheap to
 * reason about, and it makes the roster play differently (bullets bounce off
 * heavy armour, bombs flatten buildings, missiles punish aircraft).
 */
export const DAMAGE_MULTIPLIERS: Record<DamageType, Record<ArmorClass, number>> = {
  bullet: { light: 1, heavy: 0.6, building: 0.25, air: 1 },
  cannon: { light: 1.1, heavy: 0.85, building: 0.6, air: 0.3 },
  laser: { light: 1, heavy: 1, building: 0.55, air: 0.75 },
  missile: { light: 0.9, heavy: 0.9, building: 0.7, air: 1.4 },
  bomb: { light: 1.2, heavy: 1, building: 1.3, air: 0 }
};

export const MAX_MATCH_SECONDS = 60 * 45;

/** Player team palette is presentation data, kept here so server and client agree. */
/** Team 0 is the local/friendly side and reads green; team 1 is the enemy red. */
export const TEAM_NAMES = ["Verdant", "Ember"] as const;
