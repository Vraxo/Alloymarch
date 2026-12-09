/**
 * Shared simulation types for Alloymarch.
 *
 * Everything in `src/game` and `src/content` is host-agnostic: it must not touch
 * the DOM, Three.js, WebSockets, timers or the filesystem. The browser, the
 * authoritative match server and the headless test runner all drive the same
 * code through `createMatch`, `stepMatch` and `applyCommand`.
 */

import type { FogMode } from "./fog";

export type TeamId = 0 | 1;
export type PlayerId = number;

export interface Vec2 {
  x: number;
  y: number;
}

export type UnitKind =
  | "builder"
  | "scout"
  | "tank"
  | "hover-tank"
  | "artillery"
  | "heavy-tank"
  | "laser-tank"
  | "missile-vehicle"
  | "combat-engineer"
  | "gunship"
  | "bomber"
  | "interceptor";

export type BuildingKind =
  | "command-center"
  | "extractor"
  | "fabricator"
  | "land-factory"
  | "air-factory"
  | "turret"
  | "aa-turret"
  | "repair-bay"
  | "laser-defense";

export type EntityKind = UnitKind | BuildingKind;

export type ArmorClass = "light" | "heavy" | "building" | "air";
export type DamageType = "bullet" | "cannon" | "laser" | "missile" | "bomb";
export type ProjectileKind = "bullet" | "shell" | "missile" | "bomb" | "beam" | "flame";

export interface WeaponSpec {
  damage: number;
  damageType: DamageType;
  range: number;
  cooldown: number;
  projectile: ProjectileKind;
  /** Travel speed for projectile weapons. Beam weapons resolve instantly. */
  projectileSpeed: number;
  /** Enemies this weapon may engage. Buildings count as ground. */
  targets: "ground" | "air" | "both";
  splashRadius?: number;
  burst?: number;
  /** Projectiles that a Laser Defense can shoot down. */
  interceptable?: boolean;
  /** Artillery must stop to fire. */
  requiresStop?: boolean;
}

export interface BuilderSpec {
  /** Construction progress per second, as a fraction of the target's build time. */
  buildRate: number;
  /** Hit points restored per second. */
  repairRate: number;
  /** How close the builder must be to work. */
  range: number;
}

export interface UnitDefinition {
  kind: UnitKind;
  name: string;
  role: "builder" | "combat" | "air";
  description: string;
  cost: number;
  buildTime: number;
  hp: number;
  armor: ArmorClass;
  domain: "ground" | "air";
  radius: number;
  speed: number;
  vision: number;
  weapon?: WeaponSpec;
  builder?: BuilderSpec;
  tier: 1 | 2 | 3;
}

export interface BuildingLevel {
  hp: number;
  vision: number;
  income?: number;
  weapon?: WeaponSpec;
  produces?: UnitKind[];
  /** Display name for this tier when it differs from the structure name. */
  name?: string;
  /** Cost and time to upgrade into this level. */
  upgradeCost?: number;
  upgradeTime?: number;
  /**
   * Building level that must be installed before this upgrade can start.
   * Defaults to the previous tier, so linear rosters stay linear; branch
   * upgrades (turret gun/artillery/fire mounts) name their prerequisite.
   */
  requires?: number;
  /** Intercepts enemy projectiles inside this radius. */
  interceptRadius?: number;
  /** Repairs allied units and buildings inside this radius. */
  repairAura?: {
    radius: number;
    /** Hit points restored per second. */
    rate: number;
    /** Construction progress per second, as a fraction of build time. */
    buildRate?: number;
  };
}

export interface BuildingDefinition {
  kind: BuildingKind;
  name: string;
  description: string;
  cost: number;
  buildTime: number;
  footprint: { w: number; h: number };
  armor: ArmorClass;
  radius: number;
  /** Command Center may not be built by builders. */
  buildable: boolean;
  /** Extractors may only be placed on resource pools. */
  requiresResourcePool?: boolean;
  levels: BuildingLevel[];
}

export interface BuilderJob {
  /** Both construction and repair use the builder's engineering loop. */
  type: "build" | "repair";
  targetId: number;
}

export interface UnitOrderState {
  mode: "idle" | "move" | "attack-move" | "attack" | "hold" | "build" | "repair";
  /** Final destination for move-style orders. */
  goal: Vec2 | null;
  targetId: number | null;
  /** Last path request time, used to throttle replanning. */
  nextRepathAt: number;
}

export interface UnitState {
  category: "unit";
  id: number;
  kind: UnitKind;
  ownerId: PlayerId;
  team: TeamId;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  radius: number;
  vision: number;
  /** Hull heading. Only movement turns it, at the hull's own turn rate. */
  facing: number;
  /**
   * Weapon aim. Tracks whatever the unit is shooting at, so a hull facing one
   * way can fire somewhere else. Kept separate from `facing` so a stationary
   * unit does not pivot its chassis every time it picks a new target.
   */
  aim: number;
  cooldown: number;
  kills: number;
  order: UnitOrderState;
  /** Engineering jobs queued after the current order, oldest first. */
  jobQueue: BuilderJob[];
  path: Vec2[];
  /** Kept for renderer interpolation inside the same host. */
  prevX: number;
  prevY: number;
  createdAt: number;
  lastDamageAt: number;
}

export interface ProductionItem {
  kind: UnitKind;
  remaining: number;
  total: number;
}

export interface BuildingState {
  category: "building";
  id: number;
  kind: BuildingKind;
  ownerId: PlayerId;
  team: TeamId;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  radius: number;
  vision: number;
  facing: number;
  cooldown: number;
  kills: number;
  /** 1-based index into the building definition's levels. */
  level: number;
  built: boolean;
  buildProgress: number;
  footprint: { w: number; h: number };
  queue: ProductionItem[];
  upgrade: { targetLevel: number; remaining: number; total: number; cost: number } | null;
  rally: Vec2 | null;
  createdAt: number;
  lastDamageAt: number;
}

export type EntityState = UnitState | BuildingState;

export interface Projectile {
  id: number;
  team: TeamId;
  ownerId: PlayerId;
  /** Entity that fired this projectile, for kill attribution. */
  sourceId: number;
  kind: ProjectileKind;
  x: number;
  y: number;
  z: number;
  targetId: number | null;
  targetX: number;
  targetY: number;
  speed: number;
  damage: number;
  damageType: DamageType;
  splashRadius: number;
  canHitAir: boolean;
  interceptable: boolean;
  sourceKind: EntityKind;
  /** Visual barrel/launch origin. */
  originX: number;
  originY: number;
}

export type EffectKind =
  | "muzzle"
  | "impact"
  /** A compact projectile burst: splash damage without the full blast show. */
  | "burst"
  | "explosion"
  | "beam"
  | "intercept"
  | "death"
  | "repair"
  /** Short-lived tongue of fire from a flame projector. */
  | "flame"
  /** Burnt-out remains of a vehicle, left on the battlefield for a while. */
  | "wreck";

export interface Effect {
  id: number;
  kind: EffectKind;
  x: number;
  y: number;
  z: number;
  /** Visual radius hint. */
  radius: number;
  /** Seconds left before the client discards it. */
  ttl: number;
  team: TeamId;
  fromX?: number;
  fromY?: number;
  /** Heading for corpse visuals, so a wreck lies as it fell. */
  facing?: number;
  /** Model to reuse for corpse visuals (a wreck shows the vehicle it was). */
  modelKind?: EntityKind;
  fromZ?: number;
}

export type SimEventType =
  | "unit-ready"
  | "building-ready"
  | "upgrade-ready"
  | "entity-destroyed"
  | "player-eliminated"
  | "under-attack"
  | "insufficient-credits"
  | "command-rejected"
  | "match-ended"
  | "countdown";

export interface SimEvent {
  type: SimEventType;
  ownerId?: PlayerId;
  team?: TeamId;
  kind?: EntityKind;
  x?: number;
  y?: number;
  at?: number;
  message?: string;
  seconds?: number;
}

export interface PlayerStats {
  unitsBuilt: number;
  unitsLost: number;
  kills: number;
  creditsEarned: number;
  buildingsBuilt: number;
  buildingsLost: number;
}

export interface PlayerState {
  id: PlayerId;
  team: TeamId;
  name: string;
  credits: number;
  income: number;
  alive: boolean;
  isBot: boolean;
  difficulty: BotDifficulty | null;
  /** Deployment slot this player starts from; null when auto-assigned. */
  spawnSlot: number | null;
  /** Match-wide handicap applied to income, used by AI difficulty. */
  incomeMultiplier: number;
  stats: PlayerStats;
}

export type BotDifficulty = "easy" | "normal" | "hard";

export type Terrain = 0 | 1 | 2 | 3 | 4;
export type MapTheme = "verdant" | "ashen";

export const TERRAIN_GROUND = 0;
export const TERRAIN_ROCK = 1;
export const TERRAIN_POOL = 2;
export const TERRAIN_WATER = 3;
export const TERRAIN_LAVA = 4;

export interface MatchMap {
  id: string;
  name: string;
  theme: MapTheme;
  width: number;
  height: number;
  tileSize: number;
  terrain: Terrain[];
  /** Deployment slots in world space. At least four are generated. */
  spawns: Vec2[];
  pools: Vec2[];
  seed: number;
}

export type MatchPhase = "playing" | "finished";

export interface MatchState {
  tick: number;
  time: number;
  seed: number;
  rngState: number;
  map: MatchMap;
  players: PlayerState[];
  entities: EntityState[];
  projectiles: Projectile[];
  effects: Effect[];
  events: SimEvent[];
  /** Per-match fog setting; affects snapshots and the client overlay only. */
  fogMode: FogMode;
  /**
   * Remembered sight grid per team for `basic` fog. A tile holding
   * `VISIBLE` (2) has been explored and stays visible to that team.
   */
  fogMemory: [Uint8Array, Uint8Array];
  /** Commands waiting for the next simulation tick. */
  commandQueue: Command[];
  nextId: number;
  phase: MatchPhase;
  winnerTeam: TeamId | null;
  endedAt: number | null;
  counts: { entities: number; projectiles: number };
}

/* ------------------------------------------------------------------ */
/* Commands                                                            */
/* ------------------------------------------------------------------ */

export interface CommandBase {
  playerId: PlayerId;
  /** Server-assigned tick at which the command is applied. */
  tick?: number;
}

export type Command = CommandBase &
  (
    | { type: "move"; unitIds: number[]; x: number; y: number; attackMove?: boolean }
    | { type: "attack"; unitIds: number[]; targetId: number }
    | { type: "hold"; unitIds: number[]; hold: boolean }
    | { type: "stop"; unitIds: number[] }
    | { type: "build"; builderIds: number[]; buildingKind: BuildingKind; tileX: number; tileY: number; queue?: boolean }
    | { type: "assist-build"; builderIds: number[]; buildingId: number; queue?: boolean }
    | { type: "cancel-build"; buildingId: number }
    | { type: "repair"; builderIds: number[]; targetId: number; queue?: boolean }
    | { type: "produce"; buildingId: number; unitKind: UnitKind }
    | { type: "cancel-production"; buildingId: number; index: number }
    /** Omit `targetLevel` to take the first available upgrade. */
    | { type: "upgrade"; buildingId: number; targetLevel?: number }
    | { type: "cancel-upgrade"; buildingId: number }
    | { type: "set-rally"; buildingId: number; x: number; y: number }
  );

export type CommandResult = { ok: true; applied: number } | { ok: false; error: string };

/* ------------------------------------------------------------------ */
/* Snapshots                                                           */
/* ------------------------------------------------------------------ */

export interface SnapshotPlayer {
  id: PlayerId;
  team: TeamId;
  /** Deployment pad this commander holds; drives their per-commander colour. */
  spawnSlot: number;
  name: string;
  credits: number;
  income: number;
  alive: boolean;
  isBot: boolean;
  stats: PlayerStats;
}

export interface MatchSnapshot {
  tick: number;
  time: number;
  phase: MatchPhase;
  winnerTeam: TeamId | null;
  viewerTeam: TeamId | null;
  fogMode: FogMode;
  players: SnapshotPlayer[];
  entities: EntityState[];
  projectiles: Projectile[];
  effects: Effect[];
  events: SimEvent[];
  counts: { entities: number; projectiles: number };
}

export interface MatchResult {
  winnerTeam: TeamId | null;
  durationSeconds: number;
  players: SnapshotPlayer[];
}
