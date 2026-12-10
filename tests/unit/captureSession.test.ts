// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalBattleConfig } from "../../src/battle/battleController";

/**
 * The capture end to end, minus the GPU.
 *
 * There is no headless browser in CI, so the real frame timing can only be
 * checked by a human on a real machine. What *can* be checked here is
 * everything around it: that the phases run in order for their stated duration,
 * that a capture drives a real battle through the real config path, that it
 * tears the battle down and goes home, and that a manual run waits for F8.
 *
 * The battle itself is faked — but only its *interior* (a match to spawn into,
 * a camera to point). The capture still goes through `startCaptureBattle` and
 * still calls the controller's frame observer, which is the wiring that would
 * break silently.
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

function makeFakeBattle() {
  const focusSpy = vi.fn();
  const zoomSpy = vi.fn();
  const stop = vi.fn();
  return {
    focusSpy,
    zoomSpy,
    stop,
    battle: {
      localMatch: null as unknown,
      scene: {
        focusSpy,
        zoomSpy,
        zoom: 1,
        focus: (point: { x: number; y: number }) => focusSpy(point),
        zoomBy: (factor: number) => {
          zoomSpy(factor);
        }
      },
      stop
    }
  };
}

/** Drive a fake rAF loop that calls the capture's observer on every frame. */
function installFrameLoop(controller: { observer: ((s: unknown) => void) | null }) {
  let handle = 0;
  let running = true;
  const loop = (): void => {
    if (!running) return;
    handle = window.requestAnimationFrame(loop);
    controller.observer?.({
      start: performance.now(),
      ms: 1,
      sinceLast: 16.7,
      phase: "battle"
    });
  };
  handle = window.requestAnimationFrame(loop);
  return () => {
    running = false;
    window.cancelAnimationFrame(handle);
  };
}

describe("capture session", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "performance", "Date"] });
    vi.stubGlobal("ResizeObserver", FakeObserver);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "table").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("runs the four scripted phases in order and reports each one", async () => {
    const fake = makeFakeBattle();
    const controller = { observer: null as ((s: unknown) => void) | null };
    const stopLoop = installFrameLoop(controller);

    const { CaptureSession } = await import("../../src/app/perfCapture");
    const started: LocalBattleConfig[] = [];
    const returned = vi.fn();
    const session = new CaptureSession(
      {
        startCaptureBattle: (config, onFrame) => {
          started.push(config);
          controller.observer = onFrame as (s: unknown) => void;
          return fake.battle as never;
        },
        returnHome: returned
      },
      "scripted",
      2,
      // `maybeStartCapture` wires the shell's "go home" here; a finished capture
      // must not leave the player staring at a stopped battle.
      returned
    );
    session.start();

    // Two seconds per phase, four phases: advance well past the end.
    await vi.advanceTimersByTimeAsync(9_000);
    const report = await session.done;

    expect(started).toHaveLength(1);
    // The capture drives the ordinary local match, unmodified.
    expect(started[0].mode).toBe("local");
    expect(started[0].mapId).toBe("ashwater-delta");
    expect(report.phases.map((phase) => phase.phase)).toEqual(["spawn-idle", "action", "map-overview", "close-up"]);
    for (const phase of report.phases) expect(phase.frames).toBeGreaterThan(0);
    expect(fake.stop).toHaveBeenCalled();
    expect(returned).toHaveBeenCalled();
    stopLoop();
  });

  it("does not let a manual run end on its own", async () => {
    const fake = makeFakeBattle();
    const controller = { observer: null as ((s: unknown) => void) | null };
    const stopLoop = installFrameLoop(controller);

    const { CaptureSession } = await import("../../src/app/perfCapture");
    const session = new CaptureSession(
      {
        startCaptureBattle: (_config, onFrame) => {
          controller.observer = onFrame as (s: unknown) => void;
          return fake.battle as never;
        },
        returnHome: () => {}
      },
      "manual",
      2
    );
    session.start();

    await vi.advanceTimersByTimeAsync(30_000);
    // Still running: a manual capture waits for the player.
    expect(fake.stop).not.toHaveBeenCalled();

    // F8 finishes it.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "F8" }));
    const report = await session.done;
    expect(report.phases.map((phase) => phase.phase)).toEqual(["manual"]);
    expect(fake.stop).toHaveBeenCalled();
    stopLoop();
  });

  it("publishes the report for a console-driven scripted run", async () => {
    const fake = makeFakeBattle();
    const controller = { observer: null as ((s: unknown) => void) | null };
    const stopLoop = installFrameLoop(controller);

    const { CaptureSession } = await import("../../src/app/perfCapture");
    const session = new CaptureSession(
      {
        startCaptureBattle: (_config, onFrame) => {
          controller.observer = onFrame as (s: unknown) => void;
          return fake.battle as never;
        },
        returnHome: () => {}
      },
      "scripted",
      2
    );
    session.start();

    const published = (window as unknown as { __alloymarchPerf?: { whenDone: Promise<unknown>; report: () => unknown } })
      .__alloymarchPerf;
    expect(published).toBeTruthy();
    expect(typeof published?.report).toBe("function");

    await vi.advanceTimersByTimeAsync(9_000);
    const report = (await session.done) as { phases: { phase: string }[] };
    expect(report.phases.map((phase) => phase.phase)).toContain("action");
    stopLoop();
  });
});
