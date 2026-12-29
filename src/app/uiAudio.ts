/**
 * Small, self-contained UI audio layer.
 *
 * The click, confirm, back and error sounds are real WAV assets in
 * `public/audio`. Hover is deliberately silent: the interface already animates
 * on pointer-over, and repeated ticks fight the industrial battle audio. The
 * menu theme is optional: if `menu-theme.mp3` is missing, the menu simply stays
 * silent until the track is added.
 *
 * Media elements are created lazily so the menu works in headless tests and in
 * browsers that block autoplay until the first pointer gesture.
 */

import { clamp01 } from "../engine/math";

export type UiSound = "click" | "confirm" | "back" | "error";

const SOUND_FILES: Record<UiSound, string> = {
  click: "ui-click.wav",
  confirm: "ui-confirm.wav",
  back: "ui-back.wav",
  error: "ui-error.wav"
};

const SOUND_VOLUME: Record<UiSound, number> = {
  click: 0.26,
  confirm: 0.3,
  back: 0.22,
  error: 0.28
};

let audioSupport: boolean | null = null;

function canPlayAudio(): boolean {
  if (audioSupport !== null) return audioSupport;
  if (typeof Audio === "undefined") {
    audioSupport = false;
    return audioSupport;
  }
  try {
    const probe = new Audio();
    audioSupport = probe.canPlayType("audio/wav") !== "";
  } catch {
    audioSupport = false;
  }
  return audioSupport;
}

function assetUrl(file: string): string {
  const base = import.meta.env.BASE_URL || "./";
  return `${base}audio/${file}`;
}

export class UiAudio {
  private readonly cache = new Map<UiSound, HTMLAudioElement>();
  private muted: boolean;
  private volume: number;

  constructor(muted = false, volume = 1) {
    this.muted = muted;
    this.volume = clampVolume(volume);
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  setVolume(volume: number): void {
    this.volume = clampVolume(volume);
  }

  play(name: UiSound): void {
    if (this.muted || this.volume <= 0 || !canPlayAudio()) return;
    let audio = this.cache.get(name);
    if (!audio) {
      audio = new Audio(assetUrl(SOUND_FILES[name]));
      audio.preload = "auto";
      this.cache.set(name, audio);
    }
    try {
      audio.currentTime = 0;
      audio.volume = SOUND_VOLUME[name] * this.volume;
      const result = audio.play() as Promise<void> | undefined;
      if (result && typeof result.catch === "function") result.catch(() => undefined);
    } catch {
      // Media playback is best-effort: a blocked or unsupported clip must never
      // interrupt the interface.
    }
  }
}

export class MenuMusic {
  private audio: HTMLAudioElement | null = null;
  private wanted = false;
  private muted: boolean;
  private volume: number;
  private unavailable = false;

  constructor(muted = false, volume = 1) {
    this.muted = muted;
    this.volume = clampVolume(volume);
    // Autoplay is normally blocked until a gesture. Any pointer or key press
    // attempts to resume the loop.
    window.addEventListener("pointerdown", this.retry, { capture: true });
    window.addEventListener("keydown", this.retry, { capture: true });
  }

  get isPlaying(): boolean {
    return Boolean(this.audio && !this.audio.paused && this.wanted && !this.muted && this.volume > 0);
  }

  start(): void {
    this.wanted = true;
    if (this.muted || this.volume <= 0 || !canPlayAudio()) return;
    this.ensure();
    this.tryPlay();
  }

  stop(): void {
    this.wanted = false;
    this.audio?.pause();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      this.audio?.pause();
    } else if (this.wanted) {
      this.ensure();
      this.applyVolume();
      this.tryPlay();
    }
  }

  setVolume(volume: number): void {
    this.volume = clampVolume(volume);
    this.applyVolume();
    if (!this.muted && this.wanted && this.volume > 0) {
      this.ensure();
      this.applyVolume();
      this.tryPlay();
    }
  }

  destroy(): void {
    this.stop();
    window.removeEventListener("pointerdown", this.retry, { capture: true });
    window.removeEventListener("keydown", this.retry, { capture: true });
    this.audio = null;
  }

  private retry = (): void => {
    if (!this.wanted || this.muted || this.volume <= 0) return;
    this.ensure();
    this.tryPlay();
  };

  private ensure(): void {
    if (this.audio || this.unavailable || !canPlayAudio()) return;
    const audio = new Audio(assetUrl("menu-theme.mp3"));
    audio.loop = true;
    audio.preload = "auto";
    audio.volume = 0.2 * this.volume;
    audio.addEventListener("error", () => {
      this.unavailable = true;
    });
    this.audio = audio;
  }

  private applyVolume(): void {
    if (this.audio) this.audio.volume = 0.2 * this.volume;
  }

  private tryPlay(): void {
    if (!this.audio || this.muted || this.volume <= 0 || !this.wanted) return;
    try {
      const result = this.audio.play() as Promise<void> | undefined;
      if (result && typeof result.catch === "function") result.catch(() => undefined);
    } catch {
      // Retried on the next gesture.
    }
  }
}

/** A missing or non-numeric level means "as loud as it was designed to be". */
function clampVolume(volume: number): number {
  return Number.isFinite(volume) ? clamp01(volume) : 1;
}
