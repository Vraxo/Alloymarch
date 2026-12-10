// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { BattleHud, type HudCallbacks } from "../../src/battle/hud";
import type { BattleScene } from "../../src/battle/render3d/battleScene";
import { createView } from "../../src/battle/viewState";
import { createMatch } from "../../src/game/match";

/**
 * The credits badge.
 *
 * Two things were wrong with it. The income figure was printed with
 * `toFixed(1)`, so an integer income rendered as `14.0` — the counter showed a
 * decimal even when there was nothing fractional about it. And it carried a
 * `/s` suffix, which the `+` and the badge already imply.
 *
 * The decimal was not merely cosmetic: a hard AI earns at a 1.15 multiplier, so
 * a real balance and a real income can genuinely be fractional, and that is what
 * has to be kept off the display.
 */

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

function harness() {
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
  const badge = host.querySelector(".credits-block .resource-value") as HTMLElement;
  return {
    hud,
    badge,
    cleanup() {
      hud.destroy();
      host.remove();
    }
  };
}

/** A view whose only player is the viewer, with the given economy. */
function economyView(credits: number, income: number) {
  const match = createMatch({ seed: 7, players: [{ name: "a", team: 0 }, { name: "b", team: 1 }] });
  const view = createView(match.state.map, 0, 0);
  view.players.push({
    id: 0,
    team: 0,
    spawnSlot: 0,
    name: "a",
    credits,
    income,
    alive: true,
    isBot: false,
    stats: { kills: 0, unitsBuilt: 0, buildingsBuilt: 0, buildingsLost: 0, unitsLost: 0, creditsEarned: 0 }
  });
  return { view, match };
}

function render(credits: number, income: number): string {
  const game = harness();
  try {
    const { view } = economyView(credits, income);
    const clock = vi.spyOn(performance, "now").mockReturnValue(10_000);
    game.hud.update(view, new Set(), { placementKind: null });
    clock.mockRestore();
    return game.badge.textContent ?? "";
  } finally {
    game.cleanup();
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("credits badge", () => {
  it("shows a whole balance with no decimal point", () => {
    const text = render(3500, 0);
    expect(text).toBe("$3,500");
    expect(text).not.toContain(".0");
  });

  it("shows integer income without a trailing decimal", () => {
    // The regression: `toFixed(1)` turned an integer 14 into "14.0".
    const text = render(3500, 14);
    expect(text).toBe("$3,500 (+14)");
    expect(text).not.toContain(".0");
  });

  it("does not print a per-second suffix", () => {
    const text = render(1200, 20);
    expect(text).not.toMatch(/\/\s*s/i);
    expect(text).not.toContain("per second");
  });

  it("keeps a fractional balance off the display", () => {
    // A hard AI earns at a 1.15 multiplier, so balances really do come out as
    // 1234.5678. The badge shows whole credits.
    expect(render(1234.5678, 0)).toBe("$1,235");
  });

  it("keeps fractional income off the display", () => {
    expect(render(500, 16.1)).toBe("$500 (+16)");
  });

  it("rounds rather than truncating, so a short frame does not read a unit low", () => {
    // 3499.7 is a balance one frame short of 3500; flooring would show 3,499.
    expect(render(3499.7, 0)).toBe("$3,500");
  });

  it("omits the income figure entirely at zero", () => {
    // A `+0` would claim an income the commander does not have.
    const text = render(600, 0);
    expect(text).toBe("$600");
    expect(text).not.toContain("+");
  });

  it("omits the income figure when it would round to nothing", () => {
    // A 0.4 income is real but invisible; `+0` would be worse than silence.
    const text = render(600, 0.4);
    expect(text).not.toContain("+0");
  });

  it("keeps large balances readable", () => {
    expect(render(1234567, 250)).toBe("$1,234,567 (+250)");
  });

  it("survives a non-finite balance without printing NaN", () => {
    const text = render(Number.NaN, 5);
    expect(text).not.toContain("NaN");
    expect(text).toBe("$0 (+5)");
  });
});
