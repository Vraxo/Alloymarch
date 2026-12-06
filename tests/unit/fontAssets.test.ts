import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const FONT_DIR = join(ROOT, "src", "assets", "ibm-plex");
const UI_FONT_DIR = join(ROOT, "src", "assets", "inter");
const SANS_FILES = [
  "ibm-plex-sans-latin-wdth-normal.woff2",
  "ibm-plex-sans-latin-ext-wdth-normal.woff2",
  "ibm-plex-sans-vietnamese-wdth-normal.woff2"
];
const MONO_FILES = ["ibm-plex-mono-latin-400-normal.woff2", "ibm-plex-mono-latin-700-normal.woff2"];

describe("self-hosted UI typography", () => {
  it("ships valid WOFF2 sans and mono subsets", () => {
    for (const file of [...SANS_FILES, ...MONO_FILES]) {
      const path = join(FONT_DIR, file);
      expect(existsSync(path)).toBe(true);
      expect(statSync(path).size).toBeGreaterThan(10_000);
      expect(readFileSync(path).toString("ascii", 0, 4)).toBe("wOF2");
    }
  });

  it("keeps the sans variable width axis available for display headings", () => {
    const css = readFileSync(join(ROOT, "src", "app", "styles.css"), "utf8");
    expect(css).toContain("font-family: \"IBM Plex Sans Variable\"");
    expect(css).toContain("font-stretch: 75% 100%");
    expect(css).toMatch(/\.hero-title\s*{[^}]*font-stretch: 82%/s);
    expect(css).not.toContain("Space Grotesk");
  });

  it("ships a UI-first variable font that stays sharp at HUD sizes", () => {
    for (const file of ["inter-latin-wght-normal.woff2", "inter-latin-ext-wght-normal.woff2"]) {
      const path = join(UI_FONT_DIR, file);
      expect(existsSync(path)).toBe(true);
      expect(statSync(path).size).toBeGreaterThan(20_000);
      expect(readFileSync(path).toString("ascii", 0, 4)).toBe("wOF2");
    }
    const css = readFileSync(join(ROOT, "src", "app", "styles.css"), "utf8");
    expect(css).toContain('font-family: "Inter Variable"');
    expect(css).toContain("--font-ui: \"Inter Variable\"");
    expect(css).toContain("--font-display: \"IBM Plex Sans Variable\"");
    expect(css).toContain("text-rendering: optimizeLegibility");
    expect(readFileSync(join(UI_FONT_DIR, "LICENSE"), "utf8")).toContain("SIL OPEN FONT LICENSE");
  });

  it("falls back from Plex Mono to a local monospace stack", () => {
    const css = readFileSync(join(ROOT, "src", "app", "styles.css"), "utf8");
    expect(css).toContain("--font-mono: \"IBM Plex Mono\"");
    expect(css).toContain("ui-monospace");
  });

  it("carries the OFL licences for both families", () => {
    for (const file of ["LICENSE-sans", "LICENSE-mono"]) {
      expect(readFileSync(join(FONT_DIR, file), "utf8")).toContain("SIL OPEN FONT LICENSE");
    }
  });
});
