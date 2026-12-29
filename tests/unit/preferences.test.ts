// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  clearPreference,
  isEdgeScrollEnabled,
  PREF_KEYS,
  preferences,
  readBit,
  readChoice,
  readFlag,
  readLevel,
  readText,
  resetPreferences,
  setEdgeScrollEnabled,
  writeBit,
  writeChoice,
  writeFlag,
  writeLevel,
  writeText,
  type StorageLike,
  type WritableStorage
} from "../../src/app/preferences";

/**
 * The preference door.
 *
 * Two of these behaviours are the reason the module exists at all: a key that is
 * only ever spelled one way, and a browser that is allowed to refuse storage. The
 * rest is the encoding each setting has always used, now written once.
 */

function memory(initial: Record<string, string> = {}): StorageLike & WritableStorage {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key)
  };
}

describe("encodings", () => {
  it("round-trips a flag as on/off", () => {
    const storage = memory();
    writeFlag(PREF_KEYS.edgeScroll, true, storage);
    expect(storage.getItem(PREF_KEYS.edgeScroll)).toBe("on");
    expect(readFlag(PREF_KEYS.edgeScroll, storage)).toBe(true);
    writeFlag(PREF_KEYS.edgeScroll, false, storage);
    expect(readFlag(PREF_KEYS.edgeScroll, storage)).toBe(false);
  });

  it("round-trips a bit as 1/0, the encoding audio already saved", () => {
    const storage = memory();
    writeBit(PREF_KEYS.sfxMuted, true, storage);
    expect(storage.getItem(PREF_KEYS.sfxMuted)).toBe("1");
    expect(readBit(PREF_KEYS.sfxMuted, storage)).toBe(true);
  });

  it("keeps a level as a whole percentage and reads it back as 0..1", () => {
    const storage = memory();
    writeLevel(PREF_KEYS.sfxVolume, 0.73, storage);
    expect(storage.getItem(PREF_KEYS.sfxVolume)).toBe("73");
    expect(readLevel(PREF_KEYS.sfxVolume, 1, storage)).toBeCloseTo(0.73, 10);
  });

  it("clamps a level written by hand", () => {
    const storage = memory();
    writeLevel(PREF_KEYS.musicVolume, 4, storage);
    expect(storage.getItem(PREF_KEYS.musicVolume)).toBe("100");
  });

  it("falls back when a stored level is junk", () => {
    const storage = memory({ [PREF_KEYS.sfxVolume]: "loud" });
    expect(readLevel(PREF_KEYS.sfxVolume, 0.5, storage)).toBe(0.5);
    expect(readLevel(PREF_KEYS.sfxVolume, 0.5, memory())).toBe(0.5);
  });

  it("accepts only a known choice", () => {
    const schemes = ["right-orders", "left-orders"] as const;
    const storage = memory({ [PREF_KEYS.mouseScheme]: "trackpad" });
    expect(readChoice(PREF_KEYS.mouseScheme, schemes, "right-orders", storage)).toBe("right-orders");
    writeChoice(PREF_KEYS.mouseScheme, "left-orders", storage);
    expect(readChoice(PREF_KEYS.mouseScheme, schemes, "right-orders", storage)).toBe("left-orders");
  });

  it("reports an absent or empty text as null, not as an empty name", () => {
    expect(readText(PREF_KEYS.callsign, memory())).toBeNull();
    expect(readText(PREF_KEYS.callsign, memory({ [PREF_KEYS.callsign]: "" }))).toBeNull();
    const storage = memory();
    writeText(PREF_KEYS.callsign, "Vex", storage);
    expect(readText(PREF_KEYS.callsign, storage)).toBe("Vex");
  });

  it("forgets a preference, which is how a spent resume token is dropped", () => {
    const storage = memory();
    writeText(PREF_KEYS.resumeToken, "abc123", storage);
    clearPreference(PREF_KEYS.resumeToken, storage);
    expect(readText(PREF_KEYS.resumeToken, storage)).toBeNull();
  });
});

describe("edge scroll", () => {
  it("is off until it is turned on", () => {
    // An unset key reads as false: the camera never drifts by surprise.
    expect(isEdgeScrollEnabled(memory())).toBe(false);
    const storage = memory();
    setEdgeScrollEnabled(true, storage);
    expect(isEdgeScrollEnabled(storage)).toBe(true);
    expect(storage.getItem(PREF_KEYS.edgeScroll)).toBe("on");
  });
});

describe("preferences()", () => {
  beforeEach(() => resetPreferences());

  it("uses window.localStorage when the browser allows it", () => {
    expect(preferences()).toBe(window.localStorage);
  });

  it("survives a browser that refuses storage instead of throwing on the menu", () => {
    // Safari in private mode throws from the property access itself, which used
    // to take down every screen that read a setting in its constructor.
    const original = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new Error("storage disabled");
      }
    });
    try {
      resetPreferences();
      const storage = preferences();
      expect(() => storage.setItem(PREF_KEYS.callsign, "Vex")).not.toThrow();
      // Reads back what it was given, so the session behaves normally.
      expect(storage.getItem(PREF_KEYS.callsign)).toBe("Vex");
      expect(isEdgeScrollEnabled(storage)).toBe(false);
    } finally {
      if (original) Object.defineProperty(window, "localStorage", original);
      resetPreferences();
    }
  });

  it("caches the resolved store", () => {
    expect(preferences()).toBe(preferences());
  });
});

describe("key registry", () => {
  it("names every key with the alloymarch prefix, so nothing can collide with the host page", () => {
    const keys = Object.values(PREF_KEYS);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) expect(key.startsWith("alloymarch.")).toBe(true);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
