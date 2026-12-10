import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Regression cover for the battle screen on a phone.
 *
 * The HUD was laid out for a monitor: a 244px minimap, a 24px credit count and
 * a 58px command button. At 780x360 — a phone held sideways — the minimap
 * covered most of the vertical strip of battlefield and the credit plate was
 * the largest thing on screen. Everything below is one rule of thumb: the
 * tactical picture shrinks with the short edge, the thumb-sized controls do
 * not, and nothing lands under a notch.
 */

const ROOT = resolve(__dirname, "../..");
const css = readFileSync(resolve(ROOT, "src/app/styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const html = readFileSync(resolve(ROOT, "index.html"), "utf8");

/** Bodies of every `@media` block whose prelude contains all the fragments. */
function mediaBodies(...fragments: string[]): string[] {
  const found: string[] = [];
  const opener = /@media([^{]+)\{/g;
  let match: RegExpExecArray | null;
  while ((match = opener.exec(css))) {
    const prelude = match[1];
    if (!fragments.every((fragment) => prelude.includes(fragment))) continue;
    let depth = 1;
    let index = opener.lastIndex;
    const start = index;
    while (index < css.length && depth > 0) {
      if (css[index] === "{") depth += 1;
      else if (css[index] === "}") depth -= 1;
      index += 1;
    }
    found.push(css.slice(start, index - 1));
  }
  return found;
}

/** Every `selector { ... }` rule inside a block whose selector list ends with it. */
function rules(block: string, selector: string): string[] {
  const found: string[] = [];
  for (const match of block.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const selectors = match[1]
      .split(",")
      .map((entry) => entry.trim().replace(/\s+/g, " "))
      .filter(Boolean);
    if (selectors.includes(selector)) found.push(match[2]);
  }
  return found;
}

/** Every declaration of `property`, in source order. */
function declarations(block: string, property: string): string[] {
  const found: string[] = [];
  const pattern = new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, "g");
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(block))) found.push(match[1].trim());
  return found;
}

/** The declaration the browser would actually use. */
function declare(block: string, property: string): string | null {
  const all = declarations(block, property);
  return all.length > 0 ? all[all.length - 1] : null;
}

/** The phone block of the battle HUD. */
const phone = (() => {
  const bodies = mediaBodies("pointer: coarse", "max-width: 820px");
  expect(bodies.length, "one media block covers touch and narrow battle screens").toBe(1);
  return bodies[0];
})();

describe("battle HUD on a phone", () => {
  it("shrinks the minimap with the short edge instead of pinning it at 244px", () => {
    const root = rules(phone, ".battle-ui")[0];
    expect(root).toBeTruthy();
    const width = declare(root, "--minimap-width");
    expect(width).toMatch(/^clamp\(/);
    const numbers = (width ?? "").match(/[\d.]+/g)?.map(Number) ?? [];
    expect(numbers.length).toBe(3);
    // Big enough to aim a camera jump at, small enough to leave a battlefield.
    expect(numbers[0]).toBeGreaterThanOrEqual(64);
    expect(numbers[2]).toBeLessThanOrEqual(120);

    const wrap = rules(phone, ".minimap-wrap")[0];
    expect(declare(wrap, "width")).toBe("var(--minimap-width)");
  });

  it("anchors the minimap by its top edge, so it cannot stretch down the screen", () => {
    const wrap = rules(phone, ".minimap-wrap")[0];
    // The desktop rule parks it with `bottom`, which on a tall box leaves the
    // wrap stretched from the top of the screen to the bottom.
    expect(declare(wrap, "bottom")).toBe("auto");
    expect(declare(wrap, "top")).toContain("--safe-top");
    expect(declare(wrap, "right")).toContain("--safe-right");

    const bare = rules(phone, ".battle-ui.no-selection .minimap-wrap")[0];
    expect(bare).toBeTruthy();
    expect(declare(bare, "bottom")).toBe("auto");
  });

  it("parks the alert stack under the minimap, not under where it used to be", () => {
    const alerts = rules(phone, ".alert-list")[0];
    expect(declare(alerts, "top")).toContain("var(--minimap-height)");
    expect(declare(alerts, "right")).toContain("--safe-right");
  });

  it("keeps the HUD clear of the notch and the home indicator", () => {
    const topbar = rules(phone, ".battle-topbar")[0];
    expect(declare(topbar, "top")).toContain("--safe-top");
    expect(declare(topbar, "left")).toContain("--safe-left");

    const panel = rules(phone, ".command-panel")[0];
    expect(declare(panel, "padding")).toContain("--safe-bottom");
    expect(declare(panel, "padding")).toContain("--safe-left");
    expect(declare(panel, "padding")).toContain("--safe-right");
  });

  it("drops the mouse instructions and the desktop type scale", () => {
    // "Drag to select. Right-click to move" is a lie on a touch screen, and the
    // panel has no height to spend repeating it.
    const body = rules(phone, ".selection-body")[0];
    expect(declare(body, "display")).toBe("none");

    const title = rules(phone, ".selection-title")[0];
    const size = Number.parseFloat(declare(title, "font-size") ?? "99");
    expect(size).toBeLessThan(13);

    const credits = rules(phone, ".battle-topbar .resource-value")[0];
    expect(declare(credits, "font-size")).toMatch(/^clamp\(/);
  });

  it("leaves touch targets big enough to hit with a thumb", () => {
    const button = rules(phone, ".cmd-btn")[0];
    expect(Number.parseFloat(declare(button, "height") ?? "0")).toBeGreaterThanOrEqual(44);

    const menu = rules(phone, ".battle-menu-button")[0];
    expect(Number.parseFloat(declare(menu, "width") ?? "0")).toBeGreaterThanOrEqual(44);
  });

  it("makes the pause and results panels scrollable instead of clipped", () => {
    // Centred with no max height, a seven-button pause menu on a 360px-tall
    // phone ran past the HUD's clip, so the exit actions could not be reached.
    const screen = rules(phone, ".overlay-screen")[0];
    expect(screen).toBeTruthy();
    expect(declare(screen, "padding")).toContain("--safe-bottom");

    for (const selector of [".modal-panel", ".results-panel"]) {
      const panel = rules(phone, selector)[0];
      expect(declare(panel, "max-height")).toBe("100%");
      expect(declare(panel, "overflow-y")).toBe("auto");
    }

    const action = rules(phone, ".pause-actions button")[0];
    expect(Number.parseFloat(declare(action, "min-height") ?? "0")).toBeGreaterThanOrEqual(40);
  });

  it("stacks the command bar into one column when the phone is upright", () => {
    const bodies = mediaBodies("max-width: 560px");
    const stacked = bodies.some((body) =>
      rules(body, ".command-panel").some((rule) => declare(rule, "grid-template-columns") === "minmax(0, 1fr)")
    );
    expect(stacked).toBe(true);
  });
});

describe("menu screens on a short viewport", () => {
  // A phone held sideways is shorter than the title screen's content. The
  // screens clip, so before this the bottom half of the menu was unreachable
  // rather than merely off-screen.
  const short = mediaBodies("max-height: 620px");

  it("scrolls a menu screen instead of cutting it off", () => {
    expect(short.length).toBe(1);
    const screen = rules(short[0], ".screen")[0];
    expect(declare(screen, "overflow-y")).toBe("auto");
    expect(declare(screen, "overflow-x")).toBe("hidden");
  });

  it("starts the hero at the top so the scroll can reach it", () => {
    // `align-items: center` inside a scroll container hides the overflow above
    // the scroll origin, which is the part holding the title.
    const main = rules(short[0], ".home-main")[0];
    expect(declare(main, "align-items")).toBe("flex-start");
  });
});

describe("mobile page setup", () => {
  it("lets the HUD reach the corners of a notched screen", () => {
    expect(html).toContain("viewport-fit=cover");
  });

  it("does not rubber-band or grey-flash the app on a touch device", () => {
    const shell = /(?:^|\n)html,\s*\nbody\s*\{([^}]*)\}/.exec(css);
    expect(shell).toBeTruthy();
    expect(declare(shell![1], "overscroll-behavior")).toBe("none");
    expect(declare(shell![1], "-webkit-tap-highlight-color")).toBe("transparent");
  });

  it("measures the app against the dynamic viewport, not the tallest one", () => {
    // `height: 100%` resolves against the large viewport, so the bottom of the
    // command bar hides behind the browser toolbar until it retracts.
    const root = css.indexOf(".app-root {");
    expect(root).toBeGreaterThan(-1);
    // The matching `@supports` has to come *after* the base rule, or source
    // order hands the plain 100% back to it.
    const supports = css.indexOf("@supports (height: 100dvh)", root);
    expect(supports).toBeGreaterThan(root);
    const block = css.slice(supports, css.indexOf("}", supports) + 1);
    expect(block).toContain(".app-root");
    expect(block).toContain("height: 100dvh");
  });
});
