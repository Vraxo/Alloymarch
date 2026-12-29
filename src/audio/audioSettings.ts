import {
  preferences,
  PREF_KEYS,
  readBit,
  readLevel,
  writeBit,
  writeLevel,
  type StorageLike
} from "../app/preferences";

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
  sfxMuted: PREF_KEYS.sfxMuted,
  musicMuted: PREF_KEYS.musicMuted,
  sfxVolume: PREF_KEYS.sfxVolume,
  musicVolume: PREF_KEYS.musicVolume,
  legacyMuted: PREF_KEYS.legacyMuted
} as const;

const DEFAULTS: AudioSettings = {
  sfxMuted: false,
  musicMuted: false,
  sfxVolume: 1,
  musicVolume: 1
};

function readMute(key: string, fallback: boolean, storage: StorageLike): boolean {
  const raw = storage.getItem(key);
  return raw === null ? fallback : raw === "1";
}

export function loadAudioSettings(storage: StorageLike = preferences()): AudioSettings {
  const legacyMuted = readBit(PREF_KEYS.legacyMuted, storage);
  return {
    sfxMuted: readMute(PREF_KEYS.sfxMuted, legacyMuted, storage),
    musicMuted: readMute(PREF_KEYS.musicMuted, legacyMuted, storage),
    sfxVolume: readLevel(PREF_KEYS.sfxVolume, DEFAULTS.sfxVolume, storage),
    musicVolume: readLevel(PREF_KEYS.musicVolume, DEFAULTS.musicVolume, storage)
  };
}

export function saveAudioSettings(settings: AudioSettings, storage: StorageLike = preferences()): void {
  writeBit(PREF_KEYS.sfxMuted, settings.sfxMuted, storage);
  writeBit(PREF_KEYS.musicMuted, settings.musicMuted, storage);
  writeLevel(PREF_KEYS.sfxVolume, settings.sfxVolume, storage);
  writeLevel(PREF_KEYS.musicVolume, settings.musicVolume, storage);
}

/** Anything that plays one audio channel, in the menu or in battle. */
export interface AudioChannel {
  setMuted(muted: boolean): void;
  setVolume(volume: number): void;
}

/**
 * The saved audio state, plus the rule that changes are persisted the moment
 * they happen.
 *
 * The menu and the battle each used to keep their own copy of
 * "load, mutate, save, push to the players" — four lines repeated at every
 * settings control, and the two copies had quietly diverged on whether a toggle
 * writes through before or after the sound changes. One owner means the pause
 * menu and the settings page cannot disagree, and a screen that wants to render
 * the current state just reads it.
 */
interface AudioTargets {
  sfx?: AudioChannel;
  music?: AudioChannel;
}

export class AudioPreferences {
  private readonly storage: StorageLike;
  private settings: AudioSettings;
  /** Channels to re-sync whenever the stored state changes. */
  private readonly channels = new Set<AudioTargets>();

  constructor(storage: StorageLike = preferences()) {
    this.storage = storage;
    this.settings = loadAudioSettings(storage);
  }

  get current(): AudioSettings {
    return this.settings;
  }

  /** Register the players a change must reach. Returns an unregister function. */
  track(channels: AudioTargets): () => void {
    this.channels.add(channels);
    this.apply(channels);
    return () => this.channels.delete(channels);
  }

  /** Pull the latest stored values (e.g. the settings page changed them). */
  reload(): AudioSettings {
    this.settings = loadAudioSettings(this.storage);
    for (const channels of this.channels) this.apply(channels);
    return this.settings;
  }

  /** Merge an update, persist it, and push it to every tracked channel. */
  update(update: Partial<AudioSettings>): AudioSettings {
    this.settings = { ...this.settings, ...update };
    saveAudioSettings(this.settings, this.storage);
    for (const channels of this.channels) this.apply(channels);
    return this.settings;
  }

  private apply(channels: AudioTargets): void {
    channels.sfx?.setVolume(this.settings.sfxVolume);
    channels.sfx?.setMuted(this.settings.sfxMuted);
    channels.music?.setVolume(this.settings.musicVolume);
    channels.music?.setMuted(this.settings.musicMuted);
  }
}
