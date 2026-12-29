import { clamp01 } from "../engine/math";
import type { Effect, SimEvent } from "../game/types";

/**
 * Procedural WebAudio effects. No external sound assets: everything is
 * synthesised, which keeps the slice self-contained and fast to load.
 */

type SoundName = "cannon" | "laser" | "explosion" | "blast" | "ui" | "order" | "chime" | "alarm" | "ready";

const MIN_INTERVAL: Record<SoundName, number> = {
  cannon: 55,
  laser: 70,
  explosion: 90,
  blast: 160,
  ui: 40,
  order: 90,
  chime: 400,
  alarm: 1400,
  ready: 120
};

export class GameAudio {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private lastPlayed = new Map<SoundName, number>();
  private muted = false;
  private volume = 1;
  private ambientNodes: AudioNode[] = [];

  get isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyMasterGain();
    if (muted || this.volume <= 0) this.stopAmbient();
    else this.startAmbient();
  }

  setVolume(volume: number): void {
    this.volume = clamp01(Number.isFinite(volume) ? volume : 1);
    this.applyMasterGain();
    if (this.volume <= 0) this.stopAmbient();
    else this.startAmbient();
  }

  private masterLevel(): number {
    return this.muted ? 0 : 0.32 * this.volume;
  }

  private applyMasterGain(): void {
    if (!this.master || !this.context) return;
    this.master.gain.setTargetAtTime(this.masterLevel(), this.context.currentTime, 0.05);
  }

  async resume(): Promise<void> {
    if (!this.context) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      this.context = new Ctor();
      const master = this.context.createGain();
      master.gain.value = this.masterLevel();
      master.connect(this.context.destination);
      this.master = master;

      const length = Math.floor(this.context.sampleRate * 1.2);
      const buffer = this.context.createBuffer(1, length, this.context.sampleRate);
      const data = buffer.getChannelData(0);
      for (let index = 0; index < length; index += 1) data[index] = Math.random() * 2 - 1;
      this.noiseBuffer = buffer;
    }
    if (this.context.state === "suspended") await this.context.resume();
    this.startAmbient();
  }

  private startAmbient(): void {
    if (!this.context || !this.master || this.muted || this.ambientNodes.length > 0) return;
    const context = this.context;
    const gain = context.createGain();
    gain.gain.value = 0.035;
    gain.connect(this.master);

    const filter = context.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 320;
    filter.connect(gain);

    const low = context.createOscillator();
    low.type = "sine";
    low.frequency.value = 44;
    low.connect(filter);

    const fifth = context.createOscillator();
    fifth.type = "triangle";
    fifth.frequency.value = 66;
    const fifthGain = context.createGain();
    fifthGain.gain.value = 0.35;
    fifth.connect(fifthGain);
    fifthGain.connect(filter);

    const wind = context.createBufferSource();
    wind.buffer = this.noiseBuffer;
    wind.loop = true;
    const windFilter = context.createBiquadFilter();
    windFilter.type = "bandpass";
    windFilter.frequency.value = 480;
    windFilter.Q.value = 0.6;
    const windGain = context.createGain();
    windGain.gain.value = 0.22;
    wind.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(gain);

    low.start();
    fifth.start();
    wind.start();
    this.ambientNodes = [low, fifth, wind, gain, filter, fifthGain, windFilter, windGain];
  }

  private stopAmbient(): void {
    for (const node of this.ambientNodes) {
      const source = node as OscillatorNode & AudioBufferSourceNode;
      try {
        source.stop?.();
      } catch {
        // already stopped
      }
      try {
        node.disconnect();
      } catch {
        // already disconnected
      }
    }
    this.ambientNodes = [];
  }

  play(name: SoundName, pan = 0): void {
    if (!this.context || !this.master || this.muted || this.volume <= 0) return;
    const now = performance.now();
    const last = this.lastPlayed.get(name) ?? -Infinity;
    if (now - last < MIN_INTERVAL[name]) return;
    this.lastPlayed.set(name, now);

    const context = this.context;
    const envelope = context.createGain();
    const panner = context.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, pan));
    envelope.connect(panner);
    panner.connect(this.master);
    const time = context.currentTime;

    switch (name) {
      case "cannon": {
        const noise = context.createBufferSource();
        noise.buffer = this.noiseBuffer;
        const filter = context.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.setValueAtTime(1800, time);
        filter.frequency.exponentialRampToValueAtTime(320, time + 0.18);
        noise.connect(filter);
        filter.connect(envelope);
        envelope.gain.setValueAtTime(0.4, time);
        envelope.gain.exponentialRampToValueAtTime(0.001, time + 0.22);
        noise.start(time);
        noise.stop(time + 0.24);
        this.tone("sine", 90, 48, 0.2, 0.25);
        // A short sub layer gives the gun a chassis-shaking report rather than
        // a flat arcade pop.
        this.tone("sine", 58, 34, 0.3, 0.14);
        break;
      }
      case "laser": {
        const oscillator = context.createOscillator();
        oscillator.type = "sawtooth";
        oscillator.frequency.setValueAtTime(1200, time);
        oscillator.frequency.exponentialRampToValueAtTime(180, time + 0.16);
        const filter = context.createBiquadFilter();
        filter.type = "highpass";
        filter.frequency.value = 240;
        oscillator.connect(filter);
        filter.connect(envelope);
        envelope.gain.setValueAtTime(0.2, time);
        envelope.gain.exponentialRampToValueAtTime(0.001, time + 0.2);
        oscillator.start(time);
        oscillator.stop(time + 0.22);
        break;
      }
      case "explosion":
      case "blast": {
        const noise = context.createBufferSource();
        noise.buffer = this.noiseBuffer;
        noise.playbackRate.value = 0.65;
        const filter = context.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.setValueAtTime(name === "blast" ? 700 : 1100, time);
        filter.frequency.exponentialRampToValueAtTime(70, time + 0.7);
        noise.connect(filter);
        filter.connect(envelope);
        envelope.gain.setValueAtTime(name === "blast" ? 0.55 : 0.3, time);
        envelope.gain.exponentialRampToValueAtTime(0.001, time + (name === "blast" ? 0.9 : 0.5));
        noise.start(time);
        noise.stop(time + (name === "blast" ? 1 : 0.55));
        this.tone("sine", 70, 32, 0.5, 0.3);
        this.tone("sine", 46, 24, 0.62, 0.16);
        break;
      }
      case "ui":
        // A quiet helmet-comm click rather than a musical UI tick.
        this.squelch(0.025, 0.035, panner);
        this.tone("triangle", 260, 190, 0.06, 0.055, panner);
        break;
      case "order":
        // Compact field-comm acknowledgement when a destination or rally
        // point is committed. Short enough to sit under the battle mix.
        this.squelch(0.022, 0.028, panner);
        this.tone("triangle", 520, 700, 0.055, 0.085, panner);
        this.tone("sine", 260, 320, 0.07, 0.05, panner, 0.04);
        break;
      case "chime":
        // Field-radio acknowledgement for a completed structure.
        this.squelch(0.04, 0.045, panner);
        this.tone("triangle", 420, 520, 0.09, 0.12, panner);
        this.tone("triangle", 300, 360, 0.12, 0.085, panner, 0.1);
        break;
      case "alarm":
        // Two low klaxon pulses with a sub thump underneath.
        this.tone("square", 330, 250, 0.11, 0.13, panner);
        this.tone("square", 330, 250, 0.12, 0.11, panner, 0.14);
        this.tone("sine", 62, 44, 0.24, 0.1, panner);
        break;
      case "ready":
        this.squelch(0.025, 0.03, panner);
        this.tone("triangle", 300, 420, 0.08, 0.07, panner);
        break;
    }
  }

  /** Short band-limited noise burst for radio squelch and mechanical hiss. */
  private squelch(duration: number, volume: number, panner?: StereoPannerNode, delay = 0): void {
    if (!this.context || !this.master || !this.noiseBuffer) return;
    const context = this.context;
    const source = context.createBufferSource();
    source.buffer = this.noiseBuffer;
    const filter = context.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = 1700;
    filter.Q.value = 0.8;
    const gain = context.createGain();
    const time = context.currentTime + delay;
    gain.gain.setValueAtTime(volume, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + duration);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(panner ?? this.master);
    source.start(time);
    source.stop(time + duration + 0.01);
  }

  private tone(
    type: OscillatorType,
    startFrequency: number,
    endFrequency: number,
    duration: number,
    volume: number,
    panner?: StereoPannerNode,
    delay = 0
  ): void {
    if (!this.context || !this.master) return;
    const context = this.context;
    const oscillator = context.createOscillator();
    oscillator.type = type;
    const gain = context.createGain();
    const time = context.currentTime + delay;
    oscillator.frequency.setValueAtTime(startFrequency, time);
    oscillator.frequency.exponentialRampToValueAtTime(Math.max(20, endFrequency), time + duration);
    gain.gain.setValueAtTime(volume, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + duration);
    oscillator.connect(gain);
    gain.connect(panner ?? this.master);
    oscillator.start(time);
    oscillator.stop(time + duration + 0.02);
  }

  handleEffects(effects: Effect[], listener: { x: number; y: number }, viewWidth: number): void {
    for (const effect of effects) {
      const pan = Math.max(-1, Math.min(1, (effect.x - listener.x) / Math.max(600, viewWidth)));
      switch (effect.kind) {
        case "muzzle":
          this.play("cannon", pan);
          break;
        case "beam":
        case "intercept":
          this.play("laser", pan);
          break;
        case "explosion":
          this.play(effect.radius > 80 ? "blast" : "explosion", pan);
          break;
        default:
          break;
      }
    }
  }

  handleEvent(event: SimEvent, ownPlayerId: number): void {
    if (event.type === "unit-ready" && event.ownerId === ownPlayerId) this.play("ready");
    else if (event.type === "building-ready" && event.ownerId === ownPlayerId) this.play("chime");
    else if (event.type === "upgrade-ready" && event.ownerId === ownPlayerId) this.play("chime");
    else if (event.type === "entity-destroyed") this.play("explosion");
    else if (event.type === "command-rejected" && event.ownerId === ownPlayerId) this.play("alarm");
  }

  dispose(): void {
    this.stopAmbient();
    this.context?.close().catch(() => undefined);
    this.context = null;
    this.master = null;
  }
}
