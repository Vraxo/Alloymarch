import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Regression cover for "the bar below has padding from above and below, which
 * serves no purpose besides just being black and covering screen space".
 *
 * The command panel used to be a fixed 184px (204px on large screens) box hung
 * 20px above the bottom edge with 12–16px of vertical padding. The cards inside
 * are only as tall as their content, so every one of those numbers became a
 * dead black band that hid the battlefield for nothing.
 */

const css = readFileSync(resolve(__dirname, "../../src/app/styles.css"), "utf8");

/** Every `selector { ... }` block whose selector list contains `selector`. */
function blocks(selector: string): string[] {
  const found: string[] = [];
  // Strip comments first: they contain braces and stray keywords ("height").
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const match of source.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const selectors = match[1]
      .split(",")
      .map((entry) => entry.trim().split(/\s+/).pop() ?? "");
    if (selectors.includes(selector)) found.push(match[2]);
  }
  return found;
}

function declare(block: string, property: string): string | null {
  const match = new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, "m").exec(block);
  return match ? match[1].trim() : null;
}

describe("command panel footprint", () => {
  it("is not a fixed height, so it only covers what it shows", () => {
    const panels = blocks(".command-panel");
    expect(panels.length).toBeGreaterThan(0);
    for (const block of panels) {
      expect(declare(block, "height")).toBeNull();
      expect(declare(block, "min-height")).toBeNull();
    }
  });

  it("is bounded so a long build list cannot grow the bar", () => {
    const maxHeights = blocks(".command-panel")
      .map((block) => declare(block, "max-height"))
      .filter((value): value is string => value !== null);
    expect(maxHeights.length).toBeGreaterThan(0);
    for (const value of maxHeights) expect(Number.parseFloat(value)).toBeLessThanOrEqual(220);
    // The grid has to be allowed to shrink below its content, or the cap is
    // ignored and nothing ever scrolls.
    const grid = blocks(".command-grid")[0];
    expect(declare(grid, "overflow-y")).toBe("auto");
    expect(declare(grid, "min-height")).toBe("0");
  });

  it("sits flush with the bottom edge", () => {
    const bottoms = blocks(".command-panel").map((block) => declare(block, "bottom"));
    expect(bottoms).toContain("0");
    // No media query may push it back off the bottom edge.
    for (const bottom of bottoms) {
      if (bottom === null) continue;
      expect(Number.parseFloat(bottom)).toBe(0);
    }
  });

  it("keeps vertical padding tight instead of framing empty space", () => {
    for (const block of blocks(".command-panel")) {
      const padding = declare(block, "padding");
      if (!padding) continue;
      const parts = padding.split(/\s+/).map((value) => Number.parseFloat(value));
      // 1 value = all sides, 2 = vertical/horizontal, 4 = top/right/bottom/left.
      const vertical = parts.length >= 3 ? Math.min(parts[0], parts[2]) : parts[0];
      expect(vertical).toBeLessThanOrEqual(10);
    }
    for (const selector of [".selection-panel", ".command-card"]) {
      for (const block of blocks(selector)) {
        const padding = declare(block, "padding");
        if (!padding) continue;
        const parts = padding.split(/\s+/).map((value) => Number.parseFloat(value));
        const vertical = parts.length >= 3 ? Math.min(parts[0], parts[2]) : parts[0];
        expect(vertical).toBeLessThanOrEqual(10);
      }
    }
  });

  it("keeps the floating overlays clear of the panel without a huge gap", () => {
    // The minimap and toast are parked above the bar. They used to reserve the
    // whole old panel height plus its offset, which left them floating in space.
    for (const selector of [".minimap-wrap", ".toast"]) {
      for (const block of blocks(selector)) {
        const bottom = declare(block, "bottom");
        if (!bottom || bottom === "auto") continue;
        // `calc(min(200px, 30vh) + 12px)` is offsets, not a bare pixel count:
        // read the largest fixed number out of it. The overlay must clear a
        // content-sized bar while not reserving the old 216+ of dead space.
        const numbers = bottom.match(/[\d.]+/g)?.map(Number) ?? [];
        if (numbers.length === 0) continue;
        const value = Math.max(...numbers);
        // Comfortably above a content-sized bar, nowhere near the old 216+.
        if (selector === ".minimap-wrap") expect(value).toBeLessThanOrEqual(212);
        if (selector === ".toast") expect(value).toBeLessThanOrEqual(212);
      }
    }
  });

  it("is clamped to the viewport instead of assuming a desktop monitor", () => {
    // A fixed 188/208px bar plus a 62px topbar is a huge slice of a laptop
    // screen, and on a short window the panel could grow past the bottom edge.
    // Both the height and the selection column now have viewport-aware bounds.
    const panels = blocks(".command-panel");
    // `declare` returns only the *first* declaration, and the viewport-aware
    // bound is the fallback after a fixed cap, so read the raw blocks.
    expect(panels.some((block) => /max-height:\s*min\([^)]*vh/.test(block))).toBe(true);
    const columns = blocks(".command-panel")
      .map((block) => declare(block, "grid-template-columns"))
      .filter((value): value is string => value !== null);
    // No fixed-pixel first column: a 320px column plus the command grid was
    // wider than a narrow viewport, which is how the bar overhung the edge.
    // A single 1fr stack (the phone layout) is fine; a two-column layout must
    // cap its selection column instead of pinning it.
    for (const value of columns) {
      if (value.trim() === "1fr") continue;
      expect(value).toMatch(/minmax\(/);
    }
  });

  it("clips the HUD to the screen it belongs to", () => {
    // Every HUD element is absolutely positioned inside `.battle-ui`, so that
    // box must be pinned to the viewport on all four edges and must cut any
    // overflow rather than letting it hang off the bottom of the screen.
    const block = blocks(".battle-ui")[0];
    expect(declare(block, "overflow")).toBe("hidden");
    for (const edge of ["top", "right", "bottom", "left"]) {
      expect(declare(block, edge)).toBe("0");
    }
  });
});
