// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { cssPercent, formatClock, formatCost, formatNumber, formatPercent, toCssColor } from "../../src/engine/format";
import { AudioPreferences, type AudioSettings } from "../../src/audio/audioSettings";

/**
 * Formatting shared by the menu shell and the battle HUD, plus the audio
 * preference store that both of them now drive their sound channels from.
 */

describe("formatNumber", () => {
  it("floors and groups thousands", () => {
    expect(formatNumber(1234.9)).toBe("1,234");
    expect(formatNumber(0)).toBe("0");
    expect(formatNumber(1234567)).toBe("1,234,567");
  });
});

describe("formatCost", () => {
  it("prefixes the currency the interface uses", () => {
    expect(formatCost(250)).toBe("$250");
    expect(formatCost(2500)).toBe("$2,500");
  });
});

describe("formatClock", () => {
  it("counts down match time as m:ss", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(65)).toBe("1:05");
    expect(formatClock(600)).toBe("10:00");
    expect(formatClock(2700)).toBe("45:00");
  });

  it("never renders a negative clock", () => {
    // A remaining-time label computed from a drift in frame timing can dip below
    // zero, and "-0:-1" in a top bar reads as a broken timer.
    expect(formatClock(-3)).toBe("0:00");
  });
});

describe("percentages", () => {
  it("rounds a ratio for a label", () => {
    expect(formatPercent(0.495)).toBe("50%");
    expect(formatPercent(0)).toBe("0%");
    expect(formatPercent(1)).toBe("100%");
    // Health can be overdrawn by splash damage; the label must not claim 140%.
    expect(formatPercent(1.4)).toBe("100%");
    expect(formatPercent(-0.2)).toBe("0%");
  });

  it("keeps decimals for a CSS fill so an animated bar does not step", () => {
    expect(cssPercent(0.5)).toBe("50.00%");
    expect(cssPercent(0.3333)).toBe("33.33%");
    expect(cssPercent(-1)).toBe("0.00%");
  });
});

describe("toCssColor", () => {
  it("always writes six digits", () => {
    expect(toCssColor(0x00000f)).toBe("#00000f");
    expect(toCssColor(0x2f7d3c)).toBe("#2f7d3c");
    expect(toCssColor(0xffffff)).toBe("#ffffff");
  });
});

/**
 * The audio store.
 *
 * The menu and the in-battle pause screen each used to run their own copy of
 * "merge, save, push to the players", and they had drifted on the order of those
 * steps. These assertions are the contract both screens rely on.
 */
describe("AudioPreferences", () => {
  function storage() {
    const values = new Map<string, string>();
    return {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value)
    };
  }

  class FakeChannel {
    muted: boolean | null = null;
    volume: number | null = null;
    setMuted(value: boolean): void {
      this.muted = value;
    }
    setVolume(value: number): void {
      this.volume = value;
    }
  }

  it("persists an update and pushes it to the tracked channel", () => {
    const store = storage();
    const prefs = new AudioPreferences(store);
    const sfx = new FakeChannel();
    prefs.track({ sfx });

    expect(prefs.update({ sfxVolume: 0.4 })).toEqual<AudioSettings>(expect.objectContaining({ sfxVolume: 0.4 }));
    expect(store.getItem("alloymarch.sfxVolume")).toBe("40");
    expect(sfx.volume).toBeCloseTo(0.4, 10);
  });

  it("keeps a muted channel's slider position", () => {
    const store = storage();
    const prefs = new AudioPreferences(store);
    prefs.update({ sfxVolume: 0.8, sfxMuted: true });
    expect(prefs.current.sfxMuted).toBe(true);
    expect(prefs.current.sfxVolume).toBeCloseTo(0.8, 10);
    prefs.update({ sfxMuted: false });
    expect(prefs.current.sfxVolume).toBeCloseTo(0.8, 10);
  });

  it("drives sfx and music independently", () => {
    const store = storage();
    const prefs = new AudioPreferences(store);
    const sfx = new FakeChannel();
    const music = new FakeChannel();
    prefs.track({ sfx, music });
    prefs.update({ musicMuted: true, sfxVolume: 0.25 });
    expect(music.muted).toBe(true);
    expect(sfx.muted).toBe(false);
    expect(sfx.volume).toBeCloseTo(0.25, 10);
  });

  it("picks up a change made by another screen", () => {
    const store = storage();
    const battle = new AudioPreferences(store);
    const menu = new AudioPreferences(store);
    const channel = new FakeChannel();
    battle.track({ sfx: channel });
    menu.update({ sfxMuted: true });
    expect(battle.reload().sfxMuted).toBe(true);
    expect(channel.muted).toBe(true);
  });

  it("stops pushing to a channel that has gone away", () => {
    const store = storage();
    const prefs = new AudioPreferences(store);
    const channel = new FakeChannel();
    const untrack = prefs.track({ sfx: channel });
    untrack();
    prefs.update({ sfxVolume: 0.1 });
    expect(channel.volume).toBe(1);
  });
});
