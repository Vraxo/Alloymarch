/**
 * Persistent audio preferences shared by the menu, battle HUD and settings
 * page. SFX and music keep independent mute switches and volumes: muting a
 * channel pauses it without destroying the slider position, so turning it back
 * on restores exactly the level the commander chose.
 */

export interface AudioSettings {
  sfxMuted: boolean;
  musicMuted: boolean;
  /** Linear gain from 0 to 1. */
  sfxVolume: number;
  /** Linear gain from 0 to 1. */
  musicVolume: number;
}

export const AUDIO_KEYS = {
  sfxMuted: "alloymarch.sfxMuted",
  musicMuted: "alloymarch.musicMuted",
  sfxVolume: "alloymarch.sfxVolume",
  musicVolume: "alloymarch.musicVolume",
  legacyMuted: "alloymarch.muted"
} as const;

const DEFAULTS: AudioSettings = {
  sfxMuted: false,
  musicMuted: false,
  sfxVolume: 1,
  musicVolume: 1
};

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function readLevel(raw: string | null, fallback: number): number {
  if (raw === null) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value / 100));
}

export function loadAudioSettings(storage: StorageLike = window.localStorage): AudioSettings {
  const legacyMuted = storage.getItem(AUDIO_KEYS.legacyMuted) === "1";
  const sfxMuted = storage.getItem(AUDIO_KEYS.sfxMuted);
  const musicMuted = storage.getItem(AUDIO_KEYS.musicMuted);
  return {
    sfxMuted: sfxMuted === null ? legacyMuted : sfxMuted === "1",
    musicMuted: musicMuted === null ? legacyMuted : musicMuted === "1",
    sfxVolume: readLevel(storage.getItem(AUDIO_KEYS.sfxVolume), DEFAULTS.sfxVolume),
    musicVolume: readLevel(storage.getItem(AUDIO_KEYS.musicVolume), DEFAULTS.musicVolume)
  };
}

export function saveAudioSettings(settings: AudioSettings, storage: StorageLike = window.localStorage): void {
  storage.setItem(AUDIO_KEYS.sfxMuted, settings.sfxMuted ? "1" : "0");
  storage.setItem(AUDIO_KEYS.musicMuted, settings.musicMuted ? "1" : "0");
  storage.setItem(AUDIO_KEYS.sfxVolume, String(Math.round(settings.sfxVolume * 100)));
  storage.setItem(AUDIO_KEYS.musicVolume, String(Math.round(settings.musicVolume * 100)));
}
