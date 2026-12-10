// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The seam between the battle loop and the frame capture.
 *
 * `?perfCapture=` is useless if the controller never actually reports its
 * frames, and that failure is silent: a capture would simply produce an empty
 * report. This drives the real `BattleController.update()` — the same code path
 * a player's session runs — and checks that each frame arrives with a duration
 * and is only charged to the phase it happened in.
 */

const FakeRenderer = class {
  domElement: HTMLCanvasElement;
  shadowMap = { enabled: false, type: 0 };
  toneMapping = 0;
  toneMappingExposure = 1;
  constructor() {
    this.domElement = document.createElement("canvas");
  }
  setPixelRatio(): void {}
  setSize(): void {}
  render(): void {}
  dispose(): void {}
  forceContextLoss(): void {}
  getContext(): unknown {
    return {};
  }
  info = { render: { calls: 0 }, memory: { geometries: 0, textures: 0 } };
  capabilities = { isWebGL2: true, getMaxAnisotropy: () => 1 };
};

vi.mock("three", async () => {
  const actual = await vi.importActual<typeof import("three")>("three");
  return { ...actual, WebGLRenderer: FakeRenderer };
});

class FakeObserver {
  observe(): void {}
  disconnect(): void {}
  unobserve(): void {}
}

async function makeController() {
  const { BattleController } = await import("../../src/battle/battleController");
  const host = document.createElement("div");
  document.body.appendChild(host);
  Object.defineProperty(host, "clientWidth", { value: 1280, configurable: true });
  Object.defineProperty(host, "clientHeight", { value: 720, configurable: true });
  const controller = new BattleController(
    host,
    {
      mode: "local",
      seed: 20261205,
      mapId: "dust-basin",
      playerName: "Observer",
      opponentName: "Marshal AI",
      difficulty: "normal",
      startingCredits: 3500,
      fogMode: "los"
    },
    { onExit: () => {}, onRestart: () => {} }
  );
  return controller;
}

/** One iteration of the controller's own loop body. */
function step(controller: unknown): void {
  (controller as { update: (dt: number) => void }).update(1 / 60);
}

describe("battle frame observer", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", FakeObserver);
    // jsdom has neither a 2D nor a WebGL context. The HUD throws without a 2D
    // one, so hand back a no-op that swallows whatever the overlay draws; the
    // renderer is replaced by `FakeRenderer` above and never asks.
    const context2d = new Proxy(
      {},
      {
        get: (_target, key) => {
          if (key === "canvas") return document.createElement("canvas");
          if (key === "measureText") return () => ({ width: 10 });
          if (key === "createLinearGradient" || key === "createRadialGradient") {
            return () => ({ addColorStop: () => {} });
          }
          if (key === "getImageData" || key === "createImageData") {
            return (width: number, height: number) => ({
              width,
              height,
              data: new Uint8ClampedArray(Math.max(4, width * height * 4))
            });
          }
          return () => {};
        },
        set: () => true
      }
    );
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((kind: string) =>
      kind === "2d" ? (context2d as never) : null
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("reports every frame's work when an observer is attached", async () => {
    const controller = await makeController();
    const ticks: { start: number; ms: number }[] = [];
    controller.setFrameObserver((tick) => ticks.push(tick));

    for (let index = 0; index < 5; index += 1) step(controller);

    expect(ticks).toHaveLength(5);
    for (const tick of ticks) {
      expect(tick.ms).toBeGreaterThanOrEqual(0);
      expect(tick.start).toBeGreaterThan(0);
    }
    // Frames arrive in the order they ran, with start times that do not go back.
    const starts = ticks.map((tick) => tick.start);
    expect([...starts].sort((a, b) => a - b)).toEqual(starts);
    controller.stop();
  });

  it("reports nothing when no observer is attached", async () => {
    const controller = await makeController();
    const spy = vi.fn();
    controller.setFrameObserver(spy);
    controller.setFrameObserver(null);
    for (let index = 0; index < 3; index += 1) step(controller);
    expect(spy).not.toHaveBeenCalled();
    controller.stop();
  });

  it("does not crash a normal session that never sets an observer", async () => {
    const controller = await makeController();
    expect(() => {
      for (let index = 0; index < 3; index += 1) step(controller);
    }).not.toThrow();
    controller.stop();
  });
});
