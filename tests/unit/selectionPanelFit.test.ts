// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BattleHud, type HudCallbacks } from "../../src/battle/hud";
import type { BattleScene } from "../../src/battle/render3d/battleScene";
import { createView } from "../../src/battle/viewState";
import { createMatch } from "../../src/game/match";
import { createBuildingEntity } from "../../src/game/structures";

/**
 * Regression cover for "the bottom of the selected unit UI is overshoot from and
 * cut off from the bottom" — a screenshot with `Armour: light` sliced through
 * the middle of its glyphs by the panel edge.
 *
 * A lone structure describes itself in up to ten lines. The selection panel is
 * content-sized inside a bar capped at `min(200px, 30vh)`, so on a laptop window
 * the last lines ran past the bar and were clipped mid-row. The HUD now measures
 * the room it actually has and shows only whole lines.
 */

const css = readFileSync(resolve(__dirname, "../../src/app/styles.css"), "utf8");

/** jsdom has no canvas backend, so hand the HUD a do-nothing 2D context. */
function stubCanvas2d(): void {
  const pixels = (width: number, height: number) => ({
    data: new Uint8ClampedArray(Math.max(1, width * height * 4)),
    width,
    height
  });
  const context = new Proxy(
    {
      canvas: { width: 0, height: 0 },
      createImageData: (width: number, height: number) => pixels(width, height),
      getImageData: (_x: number, _y: number, width: number, height: number) => pixels(width, height),
      measureText: (text: string) => ({ width: text.length * 6 })
    },
    {
      get(target, property) {
        if (property in target) return (target as Record<string | symbol, unknown>)[property];
        return () => undefined;
      },
      set(target, property, value) {
        (target as Record<string | symbol, unknown>)[property] = value;
        return true;
      }
    }
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function () {
    return context as unknown as CanvasRenderingContext2D;
  });
}

/**
 * A real HUD, plus a fake layout. jsdom has no layout engine, so the geometry
 * the fix depends on is pinned by hand: the selection body starts 60px down the
 * panel and the bar it lives in ends 140px below the body's top — room for four
 * 19px lines and a little slack, which is roughly a laptop in-battle bar.
 */
function harness(bodyTop = 260, barBottom = 400, rowHeight = 19) {
  stubCanvas2d();
  const host = document.createElement("div");
  Object.defineProperty(host, "clientWidth", { value: 1280 });
  Object.defineProperty(host, "clientHeight", { value: 720 });
  document.body.appendChild(host);

  const scene = {
    worldToScreen: () => ({ x: 0, y: 0 }),
    screenToWorld: () => ({ x: 0, y: 0 }),
    setDragRect: () => undefined
  } as unknown as BattleScene;

  const callbacks: HudCallbacks = {
    onBuild: () => undefined,
    onProduce: () => undefined,
    onCancelProduction: () => undefined,
    onUpgrade: () => undefined,
    onCancelUpgrade: () => undefined,
    onSurrender: () => undefined,
    onExit: () => undefined,
    onRestart: () => undefined,
    onTogglePause: vi.fn(),
    onToggleFullscreen: vi.fn(),
    getAudioSettings: () => ({ sfxMuted: false, musicMuted: false, sfxVolume: 0.8, musicVolume: 0.5 }),
    setAudioSettings: () => undefined
  };

  const hud = new BattleHud(host, scene, callbacks);
  const body = host.querySelector(".selection-body") as HTMLElement;
  const panel = host.querySelector(".selection-panel") as HTMLElement;
  const commandPanel = host.querySelector(".command-panel") as HTMLElement;

  Object.defineProperty(window, "innerHeight", { value: 720, configurable: true });
  commandPanel.getBoundingClientRect = () =>
    ({ left: 0, top: 560, width: 1280, height: barBottom - 560, right: 1280, bottom: barBottom, x: 0, y: 560, toJSON: () => ({}) }) as DOMRect;

  panel.getBoundingClientRect = () =>
    ({ left: 0, top: 200, width: 320, height: barBottom - 200, right: 320, bottom: barBottom, x: 0, y: 200, toJSON: () => ({}) }) as DOMRect;
  body.getBoundingClientRect = () =>
    ({ left: 0, top: bodyTop, width: 300, height: 0, right: 300, bottom: bodyTop, x: 0, y: bodyTop, toJSON: () => ({}) }) as DOMRect;

  const realGetComputedStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
    const style = realGetComputedStyle(element as Element, pseudo);
    if (element === body) {
      return new Proxy(style, {
        get(target, property) {
          if (property === "fontSize") return "13px";
          if (property === "lineHeight") return `${rowHeight}px`;
          return Reflect.get(target, property);
        }
      }) as CSSStyleDeclaration;
    }
    if (element === panel) {
      return new Proxy(style, {
        get(target, property) {
          if (property === "paddingBottom") return "10px";
          return Reflect.get(target, property);
        }
      }) as CSSStyleDeclaration;
    }
    return style;
  });

  return {
    host,
    hud,
    body,
    cleanup() {
      hud.destroy();
      host.remove();
    }
  };
}

/** A lone command centre: seven lines of self-description in one panel. */
function commandCentreView() {
  const match = createMatch({ seed: 11, players: [{ name: "a", team: 0 }, { name: "b", team: 1 }] });
  const centre = createBuildingEntity(match.state, 0, "command-center", 10, 8);
  centre.built = true;
  const view = createView(match.state.map, 0, 0);
  view.players.push({
    id: 0,
    team: 0,
    spawnSlot: 0,
    name: "a",
    credits: 500,
    income: 0,
    alive: true,
    isBot: false,
    stats: { kills: 0, unitsBuilt: 0, buildingsBuilt: 0, buildingsLost: 0, unitsLost: 0, creditsEarned: 0 }
  });
  view.entities.set(centre.id, centre);
  return { view, centre };
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("selection panel fit", () => {
  it("shows only complete lines, with a +N more note instead of a cut glyph", () => {
    // Room for exactly four lines, which a lone structure overruns.
    const game = harness(260, 346);
    try {
      const { view, centre } = commandCentreView();
      const clock = vi.spyOn(performance, "now").mockReturnValue(10_000);
      game.hud.update(view, new Set([centre.id]), { placementKind: null });
      clock.mockRestore();

      const lines = game.body.textContent!.split("\n");
      // 130px of room above the bar's padding holds exactly four 19px lines,
      // and the structure has more to say than that.
      expect(lines).toHaveLength(4);
      for (const line of lines) expect(line.trim().length).toBeGreaterThan(0);
      expect(lines[lines.length - 1]).toMatch(/\+\d+ more$/);
    } finally {
      game.cleanup();
    }
  });

  it("keeps the whole body when the bar has room for it", () => {
    // A tall window: 20 lines of headroom, so nothing may be dropped.
    const game = harness(260, 900);
    try {
      const { view, centre } = commandCentreView();
      const clock = vi.spyOn(performance, "now").mockReturnValue(20_000);
      game.hud.update(view, new Set([centre.id]), { placementKind: null });
      clock.mockRestore();

      const body = game.body.textContent!;
      expect(body).toContain("HP");
      expect(body).toContain("Armour:");
      expect(body).not.toContain(" more");
    } finally {
      game.cleanup();
    }
  });

  it("never reports more lines than the space holds", () => {
    // Two rows of room: exactly two lines, the second flagged as truncated.
    const game = harness(260, 260 + 10 + 19 * 2 + 4);
    try {
      const { view, centre } = commandCentreView();
      const clock = vi.spyOn(performance, "now").mockReturnValue(30_000);
      game.hud.update(view, new Set([centre.id]), { placementKind: null });
      clock.mockRestore();
      const lines = game.body.textContent!.split("\n");
      expect(lines).toHaveLength(2);
      expect(lines[1]).toMatch(/\+\d+ more$/);
    } finally {
      game.cleanup();
    }
  });
});

/** Selectors/declarations from the stylesheet, comments stripped. */
function blocks(selector: string): string[] {
  const found: string[] = [];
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

describe("selection panel stylesheet", () => {
  it("lets the panel shrink inside the bar instead of overflowing it", () => {
    for (const selector of [".selection-panel", ".command-card"]) {
      const declarations = blocks(selector);
      expect(declarations.length).toBeGreaterThan(0);
      // A grid item defaults to min-height: auto, which refuses to shrink below
      // its content — the bar then keeps the content height and the card's
      // bottom ends up outside the area it is clipped by.
      expect(declarations.some((block) => declare(block, "min-height") === "0")).toBe(true);
      for (const block of declarations) {
        const value = declare(block, "min-height");
        expect(value === null || value === "0").toBe(true);
      }
    }
  });

  it("scrolls and fades the body rather than clipping it mid-line", () => {
    const body = blocks(".selection-body")[0];
    expect(declare(body, "overflow-y")).toBe("auto");
    expect(declare(body, "overflow")).toBeNull();
    expect(declare(body, "mask-image")).toContain("linear-gradient");
  });

  it("pins the selection panel to the top of the bar", () => {
    const panel = blocks(".selection-panel");
    expect(panel.some((block) => declare(block, "align-self") === "start")).toBe(true);
    expect(panel.some((block) => declare(block, "max-height") === "100%")).toBe(true);
  });
});
