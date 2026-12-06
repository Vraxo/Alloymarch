import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const AUDIO_DIR = join(process.cwd(), "public", "audio");

function readWav(name: string): Buffer {
  return readFileSync(join(AUDIO_DIR, name));
}

describe("UI audio assets", () => {
  it("ships short mono 44.1 kHz 16-bit WAV cues", () => {
    const cues = ["ui-click.wav", "ui-confirm.wav", "ui-back.wav", "ui-error.wav"];
    for (const cue of cues) {
      const bytes = readWav(cue);
      expect(bytes.toString("ascii", 0, 4)).toBe("RIFF");
      expect(bytes.toString("ascii", 8, 12)).toBe("WAVE");
      expect(bytes.readUInt16LE(22)).toBe(1);
      expect(bytes.readUInt32LE(24)).toBe(44100);
      expect(bytes.readUInt16LE(34)).toBe(16);
      const seconds = bytes.readUInt32LE(40) / (44100 * 2);
      expect(seconds).toBeGreaterThan(0.05);
      expect(seconds).toBeLessThan(1.2);
      expect(statSync(join(AUDIO_DIR, cue)).size).toBeGreaterThan(2_000);
    }
  });

  it("keeps pointer-over silent", () => {
    expect(existsSync(join(AUDIO_DIR, "ui-hover.wav"))).toBe(false);
  });

  it("documents the optional menu theme path", () => {
    const readme = readFileSync(join(AUDIO_DIR, "README.md"), "utf8");
    expect(readme).toContain("public/audio/menu-theme.mp3");
  });
});
