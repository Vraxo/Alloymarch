// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { BattleHud, type HudCallbacks } from "../../src/battle/hud";
import type { BattleScene } from "../../src/battle/render3d/battleScene";
import type { AudioSettings } from "../../src/audio/audioSettings";
import { createView } from "../../src/battle/viewState";
import { createMap } from "../../src/game/map";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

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

  it("is one vertical stack of actions, resume first", () => {
    const game = harness();
    try {
      game.hud.showPause({ online: false });
      const panel = game.host.querySelector(".pause-panel")!;
      expect(panel).not.toBeNull();
      const actions = [...panel.querySelectorAll(".pause-actions button")].map((node) => node.textContent);
      // One button per action, in the order a commander reaches for them.
      // Surrender is last so it cannot be hit on the way to anything else.
      expect(actions).toEqual(["RESUME", "SETTINGS", "RESTART SKIRMISH", "ABANDON MISSION", "SURRENDER"]);
      // Nothing is left in the wrapped flex row the old panel used.
      expect(panel.querySelector(".modal-actions")).toBeNull();
      // Settings are a separate screen, not a wall of sliders in the middle of
      // the pause list.
      expect(labels(panel)).toEqual([]);
      const openSettings = panel.querySelector('[data-action="pause-settings"]') as HTMLButtonElement;
      expect(openSettings.textContent).toBe("SETTINGS");
    } finally {
      game.cleanup();
    }
  });

  it("keeps the copy to one line so the buttons stay on screen", () => {
    const game = harness();
    try {
      game.hud.showPause({ online: false });
      const panel = game.host.querySelector(".pause-panel")!;
      // The panel used to stack four paragraphs above the actions.
      expect(panel.querySelectorAll("p").length).toBe(1);
      expect(panel.querySelectorAll(".modal-title").length).toBe(1);
    } finally {
      game.cleanup();
    }
  });

  it("reaches settings through their own button, and comes back", () => {
    const game = harness();
    try {
      game.hud.showPause({ online: false });
      const openSettings = game.host.querySelector('[data-action="pause-settings"]') as HTMLButtonElement;
      openSettings.click();

      const panel = game.host.querySelector(".pause-panel")!;
      expect(panel.querySelector(".modal-title")?.textContent).toBe("FIELD CONFIGURATION");
      expect(labels(panel)).toEqual(["SFX", "MUSIC", "Edge scroll", "Left-click orders"]);

      const back = panel.querySelector('[data-action="pause-back"]') as HTMLButtonElement;
      back.click();
      const pausePanel = game.host.querySelector(".pause-panel")!;
      expect(pausePanel.querySelector(".modal-title")?.textContent).toBe("BATTLE PAUSED");
    } finally {
      game.cleanup();
    }
  });

  it("resumes when the dimmed field outside the panel is clicked", () => {
    const game = harness();
    try {
      game.hud.showPause({ online: false });
      const overlay = game.host.querySelector(".overlay-screen")!;
      // A click on the backdrop itself resumes.
      overlay.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(game.callbacks.onTogglePause).toHaveBeenCalledTimes(1);

      // A click inside the panel must not, or dragging a slider would dismiss
      // the menu.
      game.hud.showPause({ online: false });
      const panel = game.host.querySelector(".pause-panel") as HTMLElement;
      panel.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(game.callbacks.onTogglePause).toHaveBeenCalledTimes(1);
    } finally {
      game.cleanup();
    }
  });

  it("shows the income rate beside the credit balance", () => {
    const game = harness();
    try {
      const view = createView(createMap(20261205, "dust-basin"), 0, 0);
      view.players.push({
        id: 0,
        team: 0,
        spawnSlot: 0,
        name: "a",
        credits: 1234,
        income: 2.5,
        alive: true,
        isBot: false,
        stats: { kills: 0, unitsBuilt: 0, unitsLost: 0, buildingsBuilt: 0, buildingsLost: 0, creditsEarned: 0 }
      });
      // The HUD throttles DOM writes to ~10 Hz, so advance the clock past it.
      const clock = vi.spyOn(performance, "now");
      clock.mockReturnValue(10_000);
      game.hud.update(view, new Set(), { placementKind: null });
      const value = game.host.querySelector(".credits-block .resource-value")!;
      // The balance alone leaves the commander guessing at the rate it climbs,
      // so the income follows it. Whole credits, and no per-second suffix: the
      // `+` and the badge imply the rate. See tests/dom/creditsDisplay.test.ts.
      expect(value.textContent).toBe("$1,234 (+3)");

      // With no production there is no rate to show.
      const idle = createView(createMap(20261205, "dust-basin"), 0, 0);
      idle.players.push({
        id: 0,
        team: 0,
        spawnSlot: 0,
        name: "a",
        credits: 1235,
        income: 0,
        alive: true,
        isBot: false,
        stats: { kills: 0, unitsBuilt: 0, unitsLost: 0, buildingsBuilt: 0, buildingsLost: 0, creditsEarned: 0 }
      });
      clock.mockReturnValue(11_000);
      game.hud.update(idle, new Set(), { placementKind: null });
      expect(game.host.querySelector(".credits-block .resource-value")!.textContent).toBe("$1,235");
      clock.mockRestore();
    } finally {
      game.cleanup();
    }
  });

  it("routes the settings controls to the shared preference store", () => {
    const game = harness();
    try {
      game.hud.showPause({ online: false });
      (game.host.querySelector('[data-action="pause-settings"]') as HTMLButtonElement).click();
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

  /*
   * Coupling that only exists because the pause menu lives in its own module now.
   *
   * The menu edits the mouse scheme, but the scheme belongs to the HUD's input layer
   * and is quoted in the hint lines all over the command panel. A split that forgot to
   * hand the change back would still save it to storage, still show the correct toggle
   * on next launch — and leave the on-screen hints naming the wrong mouse button for
   * the rest of the match.
   */
  it("relabels the HUD's own hints when the pause menu changes the mouse scheme", () => {
    const game = harness();
    const controls = vi.fn();
    (game.callbacks as { onControlSettingsChanged?: () => void }).onControlSettingsChanged = controls;
    // The HUD writes DOM at most ten times a second, so the test drives the clock
    // instead of hoping two calls land far enough apart.
    let clock = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    try {
      const view = createView(createMap(20261205, "dust-basin"), 0, 0);
      game.hud.update(view, new Set(), { placementKind: null });
      expect(game.host.textContent).toContain("Right-click to move");

      game.hud.showPause({ online: false });
      (game.host.querySelector('[data-action="pause-settings"]') as HTMLButtonElement).click();
      const toggles = game.host.querySelectorAll(".pause-toggle-row .toggle");
      (toggles[1] as HTMLButtonElement).click();

      expect(controls).toHaveBeenCalledTimes(1);
      // The menu rebuilt itself on the spot, so the toggle is showing the new state.
      const reopened = game.host.querySelector(".pause-panel")!;
      expect(reopened.querySelector(".modal-title")?.textContent).toBe("FIELD CONFIGURATION");
      expect((reopened.querySelectorAll(".pause-toggle-row .toggle")[1] as HTMLButtonElement).getAttribute("aria-pressed")).toBe("true");

      clock += 200;
      game.hud.update(view, new Set(), { placementKind: null });
      expect(game.host.textContent).toContain("Left-click to move");
      expect(game.host.textContent).not.toContain("Right-click to move");
    } finally {
      game.cleanup();
    }
  });

  it("keeps the online state it was shown with when returning to the list", () => {
    const game = harness();
    try {
      game.hud.showPause({ online: true });
      (game.host.querySelector('[data-action="pause-settings"]') as HTMLButtonElement).click();
      (game.host.querySelector('[data-action="pause-back"]') as HTMLButtonElement).click();
      const panel = game.host.querySelector(".pause-panel")!;
      expect(panel.querySelector(".modal-title")?.textContent).toBe("MATCH PAUSED");
      expect(panel.querySelector(".modal-copy")?.textContent).toBe("Online matches keep running.");
    } finally {
      game.cleanup();
    }
  });

  it("ignores a reopen before any match was paused", () => {
    const game = harness();
    try {
      game.hud.goToPauseMenu();
      expect(game.host.querySelector(".pause-panel")).toBeNull();
      expect(game.host.querySelector(".overlay-screen.hidden")).not.toBeNull();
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
      const resume = [...game.host.querySelectorAll(".pause-actions button")].find(
        (node) => node.textContent === "RETURN TO BATTLE"
      ) as HTMLButtonElement;
      resume.click();
      expect(game.callbacks.onTogglePause).toHaveBeenCalledTimes(1);
      // Online pauses never offer a restart: the match is server-authoritative.
      expect([...game.host.querySelectorAll(".pause-actions button")].map((node) => node.textContent)).not.toContain(
        "RESTART SKIRMISH"
      );
    } finally {
      game.cleanup();
    }
  });

  it("stacks the pause actions in a single column", () => {
    const css = readFileSync(resolve(__dirname, "../../src/app/styles.css"), "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      ""
    );
    const block = /(?:^|\n)\.pause-actions\s*\{([^}]*)\}/.exec(css);
    expect(block).not.toBeNull();
    // A wrapped flex row put two or three buttons on a line; the pause menu is
    // a vertical stack.
    expect(block![1]).toMatch(/display:\s*grid/);
    expect(block![1]).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  });
});
