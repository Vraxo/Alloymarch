import { describe, expect, it } from "vitest";
import { loadAudioSettings, saveAudioSettings } from "../../src/audio/audioSettings";

function storage(entries: Record<string, string> = {}) {
  const map = new Map(Object.entries(entries));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    }
  };
}

describe("audio preferences", () => {
  it("keeps SFX and music sliders independent from their mute switches", () => {
    const store = storage();
    saveAudioSettings({ sfxMuted: true, musicMuted: false, sfxVolume: 0.38, musicVolume: 0.2 }, store);
    expect(store.getItem("alloymarch.sfxMuted")).toBe("1");
    expect(store.getItem("alloymarch.sfxVolume")).toBe("38");
    expect(store.getItem("alloymarch.musicMuted")).toBe("0");
    expect(store.getItem("alloymarch.musicVolume")).toBe("20");
    expect(loadAudioSettings(store)).toEqual({
      sfxMuted: true,
      musicMuted: false,
      sfxVolume: 0.38,
      musicVolume: 0.2
    });
  });

  it("migrates the old single mute preference", () => {
    expect(loadAudioSettings(storage({ "alloymarch.muted": "1" }))).toMatchObject({
      sfxMuted: true,
      musicMuted: true
    });
  });

  it("clamps malformed levels", () => {
    expect(loadAudioSettings(storage({ "alloymarch.sfxVolume": "NaN" })).sfxVolume).toBe(1);
    expect(loadAudioSettings(storage({ "alloymarch.musicVolume": "160" })).musicVolume).toBe(1);
  });
});
