// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { BattleHud, type HudCallbacks } from "../../src/battle/hud";
import type { BattleScene } from "../../src/battle/render3d/battleScene";
import { createView } from "../../src/battle/viewState";
import { createMatch } from "../../src/game/match";

/**
 * What the HUD costs per frame.
 *
 * Reported symptom: "the live simulation sometimes freezes for a second". The
 * simulation itself is not the problem — a busy match steps in about 0.14 ms
 * against a 33 ms budget. The cost was in the HUD's per-frame path:
 *
 * - `drawMinimap` built a fresh `<canvas>` element with its own backing store on
 *   every frame, roughly 60 a second, all garbage by the next one. The periodic
 *   collection of that debris is a main-thread hitch, which reads to a player as
 *   the game freezing.
 * - `drawOverlay` called `getBoundingClientRect()` and read `clientWidth` and
 *   `clientHeight` every frame. Those force a synchronous layout flush, and a
 *   flush while the DOM is dirty stalls whatever else is waiting.
 *
 * These tests count the work rather than timing it, because a wall-clock
 * assertion on a shared CI machine is flaky and would be ignored within a month.
 * Allocation and forced-layout counts are stable and are the actual cause.
 */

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
  const view = createView(createMatch({ seed: 3, players: [{ name: "a", team: 0 }, { name: "b", team: 1 }] }).state.map, 0, 0);
  view.players.push({
    id: 0,
    team: 0,
    spawnSlot: 0,
    name: "a",
    credits: 500,
    income: 10,
    alive: true,
    isBot: false,
    stats: { kills: 0, unitsBuilt: 0, buildingsBuilt: 0, buildingsLost: 0, unitsLost: 0, creditsEarned: 0 }
  });

  return {
    hud,
    host,
    view,
    cleanup() {
      hud.destroy();
      host.remove();
    }
  };
}

/**
 * Drive `frames` updates with the clock advancing, so the HUD's 10 Hz DOM
 * throttle does not short-circuit the path under test.
 */
function drive(game: ReturnType<typeof harness>, frames: number): void {
  let now = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  for (let index = 0; index < frames; index += 1) {
    now += 16.7;
    game.hud.update(game.view, new Set(), { placementKind: null });
  }
  clock.mockRestore();
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("HUD per-frame cost", () => {
  it("does not allocate a canvas element per frame", () => {
    const game = harness();
    try {
      // The constructor creates the HUD's own canvases; everything after that
      // should be drawing, not allocating.
      drive(game, 1);
      const created = vi.spyOn(document, "createElement");
      drive(game, 60);
      const canvases = created.mock.calls.filter(([tag]) => tag === "canvas");
      // A second of frames used to create ~60. The minimap fog layer is built
      // once in the constructor now.
      expect(canvases).toHaveLength(0);
      created.mockRestore();
    } finally {
      game.cleanup();
    }
  });

  it("does not force a layout flush per frame", () => {
    const game = harness();
    try {
      const rects = vi.spyOn(Element.prototype, "getBoundingClientRect");
      drive(game, 60);
      // `drawOverlay` used to read the host rect every frame and force a layout
      // flush with it. The receiver is recorded in `mock.instances`, not in
      // `mock.calls` (which holds arguments) — comparing against `calls` made an
      // earlier version of this assertion pass without checking anything.
      const hostReads = rects.mock.instances.filter((instance) => (instance as unknown as Element) === game.host);
      expect(hostReads).toHaveLength(0);
      rects.mockRestore();
    } finally {
      game.cleanup();
    }
  });

  it("still redraws the minimap after many frames", () => {
    // The optimisations must not turn the minimap into a still image: the point
    // is to stop reallocating, not to stop drawing.
    const game = harness();
    try {
      // The HUD grabs its contexts in the constructor, so spy on the context it
      // already holds rather than on `getContext`.
      const minimap = game.host.querySelector(".minimap") as HTMLCanvasElement | null;
      const canvas = minimap ?? (game.host.querySelectorAll("canvas")[1] as HTMLCanvasElement);
      const context = canvas.getContext("2d") as unknown as Record<string, unknown>;
      let clears = 0;
      const original = context.clearRect as () => void;
      context.clearRect = () => {
        clears += 1;
        original?.();
      };
      drive(game, 110);
      // 110 frames at ~60 fps is ~1.8 s, past the 100 ms DOM throttle, so the
      // minimap must have been painted repeatedly.
      expect(clears).toBeGreaterThan(1);
    } finally {
      game.cleanup();
    }
  });
});
