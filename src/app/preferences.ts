/**
 * One door to `localStorage`.
 *
 * Every preference the game keeps — callsign, edge scroll, mouse scheme, audio
 * levels, the multiplayer resume token — was reading `window.localStorage`
 * directly, with the key string retyped at each call site. Two problems showed
 * up as soon as the same setting was needed in a second place:
 *
 * - **Drift.** `alloymarch.edgeScroll` was spelled out in three modules, and two
 *   of them disagreed about whether "on" or "1" meant enabled.
 * - **Throws.** Browsers are allowed to refuse storage: Safari in private mode
 *   and any site loaded with cookies blocked throw on *property access*, not
 *   just on `setItem`. A bare read inside a screen's constructor took the whole
 *   menu down with it.
 *
 * So keys live here once, values are read and written through helpers that know
 * their own encoding, and the storage object itself is resolved defensively to
 * an in-memory fallback that behaves like the real thing until the page is
 * reloaded.
 */

import { clamp01 } from "../engine/math";

/** The half of `Storage` this module needs; tests hand in a plain object. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Storage that can also forget a key, e.g. a spent resume token. */
export interface WritableStorage extends StorageLike {
  removeItem(key: string): void;
}

/** Every key the game owns. Adding a preference means adding a line here. */
export const PREF_KEYS = {
  callsign: "alloymarch.callsign",
  edgeScroll: "alloymarch.edgeScroll",
  mouseScheme: "alloymarch.mouseScheme",
  resumeToken: "alloymarch.resumeToken",
  sfxMuted: "alloymarch.sfxMuted",
  musicMuted: "alloymarch.musicMuted",
  sfxVolume: "alloymarch.sfxVolume",
  musicVolume: "alloymarch.musicVolume",
  /** Pre-splitter single mute switch, still honoured as both channels' default. */
  legacyMuted: "alloymarch.muted"
} as const;

export type PrefKey = (typeof PREF_KEYS)[keyof typeof PREF_KEYS];

/** Storage that survives a refusal: real `localStorage`, or a silent memory twin. */
class MemoryStorage implements StorageLike {
  private readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
  removeItem(key: string): void {
    this.values.delete(key);
  }
}

let resolved: WritableStorage | null = null;

/**
 * The preferences store for this page.
 *
 * Cached after the first call, because the probe that proves storage works costs
 * a write and a delete, and a page that opens the settings panel twenty times
 * should pay it once.
 */
export function preferences(): WritableStorage {
  if (resolved) return resolved;
  const fallback = new MemoryStorage();
  try {
    const probe = "alloymarch.probe";
    window.localStorage.setItem(probe, "1");
    window.localStorage.removeItem(probe);
    resolved = window.localStorage;
  } catch {
    resolved = fallback;
  }
  return resolved;
}

/** Test hook: forget the cached store so a suite can swap `window.localStorage`. */
export function resetPreferences(): void {
  resolved = null;
}

/** Store a setting as `"1"` / `"0"`. */
export function readBit(key: PrefKey, storage: StorageLike = preferences()): boolean {
  return storage.getItem(key) === "1";
}

export function writeBit(key: PrefKey, value: boolean, storage: StorageLike = preferences()): void {
  storage.setItem(key, value ? "1" : "0");
}

/**
 * Store a setting as `"on"` / `"off"`.
 *
 * Kept distinct from `readBit` because both encodings already exist in saved
 * profiles; silently switching one for the other would reset the setting for
 * everyone who has it.
 */
export function readFlag(key: PrefKey, storage: StorageLike = preferences()): boolean {
  return storage.getItem(key) === "on";
}

export function writeFlag(key: PrefKey, value: boolean, storage: StorageLike = preferences()): void {
  storage.setItem(key, value ? "on" : "off");
}

/** A 0..1 level persisted as a whole percentage, which is what a slider edits. */
export function readLevel(key: PrefKey, fallback: number, storage: StorageLike = preferences()): number {
  const raw = storage.getItem(key);
  if (raw === null) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return clamp01(value / 100);
}

export function writeLevel(key: PrefKey, value: number, storage: StorageLike = preferences()): void {
  storage.setItem(key, String(Math.round(clamp01(value) * 100)));
}

/** Forget a preference, e.g. a resume token that has been spent. */
export function clearPreference(key: PrefKey, storage: WritableStorage = preferences()): void {
  storage.removeItem(key);
}

/** A short string, e.g. a callsign. `null` when never stored. */
export function readText(key: PrefKey, storage: StorageLike = preferences()): string | null {
  const raw = storage.getItem(key);
  return raw === null || raw === "" ? null : raw;
}

export function writeText(key: PrefKey, value: string, storage: StorageLike = preferences()): void {
  storage.setItem(key, value);
}

/** One of a known set of values, falling back when stored junk is found. */
export function readChoice<T extends string>(
  key: PrefKey,
  allowed: readonly T[],
  fallback: T,
  storage: StorageLike = preferences()
): T {
  const raw = storage.getItem(key);
  return allowed.includes(raw as T) ? (raw as T) : fallback;
}

export function writeChoice(key: PrefKey, value: string, storage: StorageLike = preferences()): void {
  storage.setItem(key, value);
}

/* ---------------- named preferences ---------------- */

/**
 * Edge scrolling, off until the commander turns it on.
 *
 * That default is deliberate: the setting is opt-in everywhere it appears, and a
 * camera that drifts when a pointer touches the edge of a laptop trackpad reads
 * as a bug. An unset key therefore means off, not on.
 */
export function isEdgeScrollEnabled(storage: StorageLike = preferences()): boolean {
  return readFlag(PREF_KEYS.edgeScroll, storage);
}

export function setEdgeScrollEnabled(value: boolean, storage: StorageLike = preferences()): void {
  writeFlag(PREF_KEYS.edgeScroll, value, storage);
}
