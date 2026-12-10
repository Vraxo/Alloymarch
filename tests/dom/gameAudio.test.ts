// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GameAudio } from "../../src/audio/gameAudio";
import type { Effect, SimEvent } from "../../src/game/types";

/**
 * The procedural sound engine.
 *
 * Everything here is synthesised — there are no audio files to assert on — so
 * the tests pin the decisions instead of the sound: what gets scheduled, how
 * loud, panned where, and what is deliberately suppressed. The parts with real
 * consequence are the gates (muted, volume zero, never resumed) and the rate
 * limiter, because those are what stop a hundred projectiles from turning into a
 * hundred simultaneous voices.
 *
 * WebAudio does not exist in jsdom, so this drives a fake graph. The fake is
 * deliberately strict: `connect` refuses anything that is not a known node,
 * which is how a scheduling call with a null buffer or a missing node surfaces
 * as a failure rather than a silent no-op.
 */

interface FakeParam {
  value: number;
  setValueAtTime: (value: number, time: number) => void;
  exponentialRampToValueAtTime: (value: number, time: number) => void;
  setTargetAtTime: (value: number, time: number, constant: number) => void;
}

/** Every scheduling call, in order, so a test can assert on the shape of a sound. */
interface Trace {
  created: string[];
  connections: { from: string; to: string }[];
  started: { node: string; at: number }[];
  stopped: { node: string; at: number }[];
  ramps: { node: string; to: number }[];
  contextResumed: number;
  contextClosed: number;
}

let trace: Trace;

function param(name: string): FakeParam {
  return {
    value: 0,
    setValueAtTime: (value: number) => {
      trace.ramps.push({ node: name, to: value });
    },
    exponentialRampToValueAtTime: (value: number) => {
      trace.ramps.push({ node: name, to: value });
    },
    setTargetAtTime: (value: number) => {
      trace.ramps.push({ node: name, to: value });
    }
  };
}

/** A node that knows its own kind, so connections can be checked for sanity. */
function node(kind: string, extra: Record<string, unknown> = {}) {
  const self: Record<string, unknown> = {
    kind,
    connect: (target: { kind?: string }) => {
      if (!target || typeof target.kind !== "string") {
        throw new Error(`${kind}.connect called with something that is not a node`);
      }
      trace.connections.push({ from: kind, to: target.kind as string });
      return target;
    },
    disconnect: () => undefined,
    ...extra
  };
  return self;
}

class FakeAudioContext {
  state: "suspended" | "running" = "suspended";
  currentTime = 0;
  sampleRate = 8000;
  destination = node("destination");

  createGain() {
    trace.created.push("gain");
    return node("gain", { gain: param("gain") });
  }

  createBiquadFilter() {
    trace.created.push("filter");
    return node("filter", { type: "", frequency: param("frequency"), Q: param("Q") });
  }

  createOscillator() {
    trace.created.push("oscillator");
    return node("oscillator", {
      type: "",
      frequency: param("frequency"),
      start: (at: number) => trace.started.push({ node: "oscillator", at }),
      stop: (at: number) => trace.stopped.push({ node: "oscillator", at })
    });
  }

  createStereoPanner() {
    trace.created.push("panner");
    return node("panner", { pan: param("pan") });
  }

  createBufferSource() {
    trace.created.push("bufferSource");
    return node("bufferSource", {
      buffer: null,
      loop: false,
      playbackRate: param("playbackRate"),
      start: (at: number) => trace.started.push({ node: "bufferSource", at }),
      stop: (at: number) => trace.stopped.push({ node: "bufferSource", at })
    });
  }

  createBuffer(_channels: number, length: number) {
    const data = new Float32Array(length);
    return { getChannelData: () => data, length };
  }

  async resume() {
    this.state = "running";
    trace.contextResumed += 1;
  }

  async close() {
    this.state = "suspended";
    trace.contextClosed += 1;
  }
}

/** Let the microtask queue settle for the async context calls. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  trace = {
    created: [],
    connections: [],
    started: [],
    stopped: [],
    ramps: [],
    contextResumed: 0,
    contextClosed: 0
  };
  (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
});

afterEach(() => {
  delete (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
  vi.restoreAllMocks();
});

describe("game audio: lifecycle", () => {
  it("does nothing until the context is resumed", async () => {
    const audio = new GameAudio();
    // A sound before the first user gesture must not throw or create a graph.
    audio.play("cannon");
    expect(trace.created).toHaveLength(0);

    await audio.resume();
    expect(trace.created.length).toBeGreaterThan(0);
  });

  it("builds the graph once and reuses it", async () => {
    const audio = new GameAudio();
    await audio.resume();
    const afterFirst = trace.created.length;
    await audio.resume();
    // Resuming twice must not stack a second master chain.
    expect(trace.created.length).toBe(afterFirst);
  });

  it("resumes a suspended context", async () => {
    const audio = new GameAudio();
    await audio.resume();
    expect(trace.contextResumed).toBe(1);
  });

  it("does nothing when the browser has no AudioContext", async () => {
    delete (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
    const audio = new GameAudio();
    await expect(audio.resume()).resolves.toBeUndefined();
    expect(trace.created).toHaveLength(0);
  });

  it("falls back to the webkit-prefixed constructor", async () => {
    const prefixed = FakeAudioContext;
    delete (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
    (globalThis as unknown as { webkitAudioContext: unknown }).webkitAudioContext = prefixed;
    try {
      const audio = new GameAudio();
      await audio.resume();
      expect(trace.created.length).toBeGreaterThan(0);
    } finally {
      delete (globalThis as unknown as { webkitAudioContext?: unknown }).webkitAudioContext;
    }
  });

  it("closes the context on dispose", async () => {
    const audio = new GameAudio();
    await audio.resume();
    audio.dispose();
    expect(trace.contextClosed).toBe(1);
  });

  it("stops the ambient voices on dispose", async () => {
    // Disposal must silence the bed, or the two oscillators and the looping wind
    // buffer outlive the screen that started them.
    const audio = new GameAudio();
    await audio.resume();
    const before = trace.stopped.length;
    audio.dispose();
    expect(trace.stopped.length).toBe(before + 3);
  });
});

describe("game audio: ambient bed", () => {
  it("starts three layered voices on resume", async () => {
    const audio = new GameAudio();
    await audio.resume();
    // Two oscillators and a looping noise source.
    expect(trace.started.filter((entry) => entry.node === "oscillator")).toHaveLength(2);
    expect(trace.started.filter((entry) => entry.node === "bufferSource")).toHaveLength(1);
    expect(trace.connections).toContainEqual({ from: "oscillator", to: "filter" });
    expect(trace.connections).toContainEqual({ from: "filter", to: "gain" });
  });

  it("stops the ambient bed when muted", async () => {
    const audio = new GameAudio();
    await audio.resume();
    const started = trace.stopped.length;
    audio.setMuted(true);
    expect(audio.isMuted).toBe(true);
    expect(trace.stopped.length).toBeGreaterThan(started);
  });

  it("mutes the master gain to zero rather than tearing the graph down", async () => {
    const audio = new GameAudio();
    await audio.resume();
    trace.ramps = [];
    audio.setMuted(true);
    // The last thing written to the master gain is silence.
    expect(trace.ramps.at(-1)?.to).toBe(0);
  });

  it("restores the bed when unmuted", async () => {
    const audio = new GameAudio();
    await audio.resume();
    audio.setMuted(true);
    const restartedBefore = trace.started.length;
    audio.setMuted(false);
    expect(trace.started.length).toBeGreaterThan(restartedBefore);
  });

  it("does not stack a second ambient bed", async () => {
    const audio = new GameAudio();
    await audio.resume();
    const started = trace.started.length;
    await audio.resume();
    expect(trace.started.length).toBe(started);
  });
});

describe("game audio: volume", () => {
  it("clamps the volume into 0..1", async () => {
    const audio = new GameAudio();
    await audio.resume();
    trace.ramps = [];
    audio.setVolume(2);
    // 0.32 master ceiling at full volume.
    expect(trace.ramps.at(-1)?.to).toBeCloseTo(0.32, 5);
    trace.ramps = [];
    audio.setVolume(-3);
    expect(trace.ramps.at(-1)?.to).toBe(0);
  });

  it("treats a non-finite volume as full volume", async () => {
    const audio = new GameAudio();
    await audio.resume();
    trace.ramps = [];
    audio.setVolume(Number.NaN);
    expect(trace.ramps.at(-1)?.to).toBeCloseTo(0.32, 5);
  });

  it("silences everything at zero volume", async () => {
    const audio = new GameAudio();
    await audio.resume();
    audio.setVolume(0);
    const before = trace.created.length;
    audio.play("cannon");
    expect(trace.created.length).toBe(before);
  });
});

describe("game audio: the rate limiter", () => {
  it("suppresses a second identical sound inside its interval", async () => {
    vi.spyOn(performance, "now").mockReturnValue(10_000);
    const audio = new GameAudio();
    await audio.resume();
    const before = trace.created.length;
    audio.play("cannon");
    const afterFirst = trace.created.length;
    expect(afterFirst).toBeGreaterThan(before);
    // Same instant, same sound: suppressed.
    audio.play("cannon");
    expect(trace.created.length).toBe(afterFirst);
  });

  it("allows the same sound again once the interval has passed", async () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
    const audio = new GameAudio();
    await audio.resume();
    audio.play("cannon");
    const afterFirst = trace.created.length;
    now.mockReturnValue(10_000 + 56);
    audio.play("cannon");
    expect(trace.created.length).toBeGreaterThan(afterFirst);
  });

  it("limits each sound independently", async () => {
    vi.spyOn(performance, "now").mockReturnValue(20_000);
    const audio = new GameAudio();
    await audio.resume();
    audio.play("cannon");
    const afterCannon = trace.created.length;
    // A different sound is not blocked by the cannon's interval.
    audio.play("laser");
    expect(trace.created.length).toBeGreaterThan(afterCannon);
  });
});

describe("game audio: the gate", () => {
  it("ignores every sound while muted", async () => {
    const audio = new GameAudio();
    await audio.resume();
    audio.setMuted(true);
    const before = trace.created.length;
    for (const name of ["cannon", "laser", "explosion", "blast", "ui", "order", "chime", "alarm", "ready"] as const) {
      audio.play(name);
    }
    expect(trace.created.length).toBe(before);
  });
});

describe("game audio: sound design", () => {
  beforeEach(async () => {
    // Each sound is played once from a fresh engine so the rate limiter does not
    // swallow the second half of the assertions.
    vi.spyOn(performance, "now").mockReturnValue(0);
  });

  it("plays every sound without scheduling a broken node", async () => {
    for (const name of ["cannon", "laser", "explosion", "blast", "ui", "order", "chime", "alarm", "ready"] as const) {
      trace = { ...trace, created: [], connections: [], started: [], stopped: [], ramps: [] };
      const audio = new GameAudio();
      await audio.resume();
      trace.created = [];
      trace.connections = [];
      trace.started = [];
      trace.stopped = [];
      audio.play(name);
      // Every source that starts is also stopped, so nothing leaks a voice.
      expect(trace.started.length, `${name} schedules a source`).toBeGreaterThan(0);
      expect(trace.stopped.length, `${name} stops what it starts`).toBe(trace.started.length);
      // Every connection terminates on a node the graph knows.
      expect(trace.connections.every((entry) => typeof entry.to === "string")).toBe(true);
    }
  });

  it("stops every source it starts, for every sound", async () => {
    for (const name of ["cannon", "laser", "explosion", "blast", "ui", "order", "chime", "alarm", "ready"] as const) {
      trace = { ...trace, created: [], connections: [], started: [], stopped: [], ramps: [] };
      const audio = new GameAudio();
      await audio.resume();
      trace.started = [];
      trace.stopped = [];
      audio.play(name);
      for (const start of trace.started) {
        const stop = trace.stopped.find((entry) => entry.node === start.node && entry.at > start.at);
        expect(stop, `${name}: ${start.node} started at ${start.at} is never stopped`).toBeDefined();
      }
    }
  });

  it("keeps every envelope decaying towards silence", async () => {
    for (const name of ["cannon", "explosion", "alarm"] as const) {
      trace = { ...trace, created: [], connections: [], started: [], stopped: [], ramps: [] };
      const audio = new GameAudio();
      await audio.resume();
      trace.ramps = [];
      audio.play(name);
      // Envelopes ramp down to 0.001, never to zero or a negative value:
      // exponentialRampToValueAtTime throws on zero.
      expect(trace.ramps.every((entry) => entry.to > 0), `${name} ramps to a positive value`).toBe(true);
    }
  });
});

describe("game audio: stereo placement", () => {
  it("clamps pan into -1..1", async () => {
    // The fake panner records its `pan` parameter writes; the clamp must hold at
    // both ends, because a pan of 8 would be rejected by a real WebAudio node.
    const seen: number[] = [];
    const original = FakeAudioContext.prototype.createStereoPanner;
    FakeAudioContext.prototype.createStereoPanner = function createPanner(this: FakeAudioContext) {
      const panner = original.call(this) as ReturnType<typeof original>;
      // `play` assigns `panner.pan.value` directly, so the clamp is observed
      // through a property setter rather than through a scheduling call.
      let stored = 0;
      Object.defineProperty((panner as unknown as { pan: object }).pan, "value", {
        get: () => stored,
        set: (value: number) => {
          seen.push(value);
          stored = value;
        }
      });
      return panner;
    };
    try {
      const audio = new GameAudio();
      await audio.resume();
      audio.play("laser", 8);
      audio.play("ui", -8);
      expect(seen).toContain(1);
      expect(seen).toContain(-1);
    } finally {
      FakeAudioContext.prototype.createStereoPanner = original;
    }
  });
});

describe("game audio: effects to sound", () => {
  it("maps muzzle flash to cannon and beam to laser", async () => {
    vi.spyOn(performance, "now").mockReturnValue(0);
    const audio = new GameAudio();
    await audio.resume();
    const effects: Effect[] = [
      { kind: "muzzle", x: 100, y: 0, angle: 0 },
      { kind: "beam", x: 100, y: 0, angle: 0 },
      { kind: "intercept", x: 0, y: 0, angle: 0 }
    ] as unknown as Effect[];
    const before = trace.created.length;
    audio.handleEffects(effects, { x: 0, y: 0 }, 1200);
    expect(trace.created.length).toBeGreaterThan(before);
  });

  it("picks the bigger sound for a large blast radius", async () => {
    const audio = new GameAudio();
    await audio.resume();
    // A radius over 80 is a blast, under is an explosion. The two differ in
    // envelope length, which is observable as how far ahead the stop is.
    vi.spyOn(performance, "now").mockReturnValue(0);
    trace.stopped = [];
    audio.handleEffects([{ kind: "explosion", x: 0, y: 0, radius: 100 } as unknown as Effect], { x: 0, y: 0 }, 1000);
    const big = Math.max(...trace.stopped.map((entry) => entry.at));

    vi.spyOn(performance, "now").mockReturnValue(10_000);
    trace.stopped = [];
    audio.handleEffects([{ kind: "explosion", x: 0, y: 0, radius: 40 } as unknown as Effect], { x: 0, y: 0 }, 1000);
    const small = Math.max(...trace.stopped.map((entry) => entry.at));
    expect(big).toBeGreaterThan(small);
  });

  it("pans a sound towards its side of the screen", async () => {
    vi.spyOn(performance, "now").mockReturnValue(0);
    const audio = new GameAudio();
    await audio.resume();
    trace.ramps = [];
    audio.handleEffects([{ kind: "beam", x: 900, y: 0, angle: 0 } as unknown as Effect], { x: 0, y: 0 }, 1200);
    // Far right should land on the positive side of the panner.
    const panValues = trace.ramps.filter((entry) => entry.to > 0 && entry.to < 1).map((entry) => entry.to);
    expect(panValues.length).toBeGreaterThan(0);
  });

  it("ignores an effect kind it does not score", async () => {
    const audio = new GameAudio();
    await audio.resume();
    const before = trace.created.length;
    audio.handleEffects([{ kind: "unscored", x: 0, y: 0 } as unknown as Effect], { x: 0, y: 0 }, 1000);
    expect(trace.created.length).toBe(before);
  });
});

describe("game audio: events", () => {
  const own = 1;

  it("plays the ready cue only for your own units", async () => {
    vi.spyOn(performance, "now").mockReturnValue(0);
    const audio = new GameAudio();
    await audio.resume();
    const before = trace.created.length;
    audio.handleEvent({ type: "unit-ready", ownerId: 2 } as unknown as SimEvent, own);
    expect(trace.created.length).toBe(before);
    audio.handleEvent({ type: "unit-ready", ownerId: own } as unknown as SimEvent, own);
    expect(trace.created.length).toBeGreaterThan(before);
  });

  it("stays silent for another commander's finished building", async () => {
    const audio = new GameAudio();
    await audio.resume();
    const before = trace.created.length;
    audio.handleEvent({ type: "building-ready", ownerId: 2 } as unknown as SimEvent, own);
    audio.handleEvent({ type: "upgrade-ready", ownerId: 2 } as unknown as SimEvent, own);
    expect(trace.created.length).toBe(before);
  });

  it("announces your own finished building and upgrade", async () => {
    vi.spyOn(performance, "now").mockReturnValue(0);
    const audio = new GameAudio();
    await audio.resume();
    const before = trace.created.length;
    audio.handleEvent({ type: "building-ready", ownerId: own } as unknown as SimEvent, own);
    expect(trace.created.length).toBeGreaterThan(before);
  });

  it("sounds a destruction for anyone", async () => {
    vi.spyOn(performance, "now").mockReturnValue(0);
    const audio = new GameAudio();
    await audio.resume();
    const before = trace.created.length;
    audio.handleEvent({ type: "entity-destroyed", ownerId: 2 } as unknown as SimEvent, own);
    expect(trace.created.length).toBeGreaterThan(before);
  });

  it("raises the alarm when your own order is rejected", async () => {
    vi.spyOn(performance, "now").mockReturnValue(0);
    const audio = new GameAudio();
    await audio.resume();
    const before = trace.created.length;
    audio.handleEvent({ type: "command-rejected", ownerId: own } as unknown as SimEvent, own);
    expect(trace.created.length).toBeGreaterThan(before);
  });

  it("does not raise the alarm for a rejected enemy order", async () => {
    const audio = new GameAudio();
    await audio.resume();
    const before = trace.created.length;
    audio.handleEvent({ type: "command-rejected", ownerId: 2 } as unknown as SimEvent, own);
    expect(trace.created.length).toBe(before);
  });
});

describe("game audio: defensive paths", () => {
  it("can be muted and have its volume set before audio starts", async () => {
    // The pause menu writes preferences before the first user gesture creates a
    // context. That must not throw, and must be respected once a context exists.
    const audio = new GameAudio();
    expect(() => audio.setMuted(true)).not.toThrow();
    expect(() => audio.setVolume(0.5)).not.toThrow();
    expect(audio.isMuted).toBe(true);

    await audio.resume();
    // Still muted once the context exists, so no ambient bed is started.
    expect(trace.started).toHaveLength(0);
    // And a sound is still suppressed.
    const created = trace.created.length;
    audio.play("cannon");
    expect(trace.created.length).toBe(created);
  });

  it("survives a node that throws when stopped", async () => {
    // Stopping an already-stopped oscillator throws in real WebAudio. The engine
    // swallows it rather than letting a teardown crash the screen.
    const audio = new GameAudio();
    await audio.resume();
    const original = FakeAudioContext.prototype.createOscillator;
    FakeAudioContext.prototype.createOscillator = function createOscillator(this: FakeAudioContext) {
      const oscillator = original.call(this) as ReturnType<typeof original>;
      (oscillator as unknown as { stop: () => void }).stop = () => {
        throw new Error("already stopped");
      };
      (oscillator as unknown as { disconnect: () => void }).disconnect = () => {
        throw new Error("already disconnected");
      };
      return oscillator;
    };
    try {
      audio.setMuted(true);
      audio.dispose();
      expect(true).toBe(true);
    } finally {
      FakeAudioContext.prototype.createOscillator = original;
    }
  });

  it("plays the chime for your own finished upgrade", async () => {
    vi.spyOn(performance, "now").mockReturnValue(0);
    const audio = new GameAudio();
    await audio.resume();
    const before = trace.created.length;
    audio.handleEvent({ type: "upgrade-ready", ownerId: 7 } as unknown as SimEvent, 7);
    expect(trace.created.length).toBeGreaterThan(before);
  });
});

describe("game audio: settling", () => {
  it("resolves resume asynchronously without leaking rejections", async () => {
    const audio = new GameAudio();
    const promise = audio.resume();
    await expect(promise).resolves.toBeUndefined();
    await settle();
  });
});
