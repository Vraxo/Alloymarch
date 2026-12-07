// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { BattleHud, type HudCallbacks } from "../../src/battle/hud";
import type { BattleScene } from "../../src/battle/render3d/battleScene";
import type { AudioSettings } from "../../src/audio/audioSettings";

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
 * The field pause menu is where Escape lands during a match, so it has to
 * expose the same settings the main menu does, plus resume/surrender/exit.
 */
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

  let audio: AudioSettings = { sfxMuted: false, musicMuted: false, sfxVolume: 0.8, musicVolume: 0.5 };
  const callbacks: HudCallbacks = {
    onBuild: () => undefined,
    onProduce: () => undefined,
    onCancelProduction: () => undefined,
    onUpgrade: () => undefined,
    onCancelUpgrade: () => undefined,
    onStop: () => undefined,
    onHold: () => undefined,
    onSurrender: () => undefined,
    onExit: () => undefined,
    onRestart: () => undefined,
    onTogglePause: vi.fn(),
    onToggleFullscreen: vi.fn(),
    getAudioSettings: () => audio,
    setAudioSettings: (next) => {
      audio = next;
    }
  };

  const hud = new BattleHud(host, scene, callbacks);
  return {
    host,
    hud,
    callbacks,
    audio: () => audio,
    cleanup() {
      hud.destroy();
      host.remove();
    }
  };
}

function labels(root: Element): string[] {
  return [...root.querySelectorAll(".pause-slider-label")].map((node) => node.textContent ?? "");
}

describe("field pause menu", () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  it("opens with resume, settings and exit actions", () => {
    const game = harness();
    try {
      game.hud.showPause({ online: false });
      const panel = game.host.querySelector(".pause-panel")!;
      expect(panel).not.toBeNull();
      const actions = [...panel.querySelectorAll(".modal-actions button")].map((node) => node.textContent);
      expect(actions).toContain("RESUME");
      expect(actions).toContain("SURRENDER");
      expect(actions).toContain("RESTART SKIRMISH");
      expect(actions).toContain("ABANDON MISSION");
      expect(labels(panel)).toEqual(["SFX", "MUSIC", "Edge scroll", "Left-click orders"]);
    } finally {
      game.cleanup();
    }
  });

  it("routes the settings controls to the shared preference store", () => {
    const game = harness();
    try {
      game.hud.showPause({ online: false });
      const panel = game.host.querySelector(".pause-panel")!;

      const slider = panel.querySelector(".pause-slider") as HTMLInputElement;
      slider.value = "35";
      slider.dispatchEvent(new Event("input"));
      expect(game.audio().sfxVolume).toBeCloseTo(0.35, 5);

      const toggles = panel.querySelectorAll(".pause-toggle-row .toggle");
      (toggles[0] as HTMLButtonElement).click();
      expect(window.localStorage.getItem("alloymarch.edgeScroll")).toBe("on");

      (toggles[1] as HTMLButtonElement).click();
      expect(window.localStorage.getItem("alloymarch.mouseScheme")).toBe("left-orders");
    } finally {
      game.cleanup();
    }
  });

  it("puts a pause button left of the credits for keyboard-free play", () => {
    const game = harness();
    try {
      const topbar = game.host.querySelector(".battle-topbar")!;
      const left = topbar.querySelector(".topbar-left")!;
      const children = [...left.children];
      expect(children[0]?.classList.contains("battle-menu-button")).toBe(true);
      expect(children[1]?.classList.contains("credits-block")).toBe(true);
      // No literal "CREDITS" label in the balance readout any more.
      expect(left.textContent).not.toContain("CREDITS");
      (children[0] as HTMLButtonElement).click();
      expect(game.callbacks.onTogglePause).toHaveBeenCalledTimes(1);
    } finally {
      game.cleanup();
    }
  });

  it("returns to battle through the controller callback", () => {
    const game = harness();
    try {
      game.hud.showPause({ online: true });
      const resume = [...game.host.querySelectorAll(".modal-actions button")].find(
        (node) => node.textContent === "RETURN TO BATTLE"
      ) as HTMLButtonElement;
      resume.click();
      expect(game.callbacks.onTogglePause).toHaveBeenCalledTimes(1);
      // Online pauses never offer a restart: the match is server-authoritative.
      expect([...game.host.querySelectorAll(".modal-actions button")].map((node) => node.textContent)).not.toContain(
        "RESTART SKIRMISH"
      );
    } finally {
      game.cleanup();
    }
  });
});
