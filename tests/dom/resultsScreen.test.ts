// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { BattleHud, type HudCallbacks } from "../../src/battle/hud";
import type { BattleScene } from "../../src/battle/render3d/battleScene";
import type { TeamId } from "../../src/game/types";

/**
 * The post-match scoreboard.
 *
 * It is the only overlay a commander cannot dismiss, so the tests care about what a
 * player actually reads: the verdict, whose rows are theirs, and which buttons exist
 * when the match was online. It is also the second caller of the shared modal shell,
 * which is how that shell earns the right to exist.
 */

function stubCanvas2d(): void {
  const context = new Proxy(
    { measureText: (text: string) => ({ width: text.length * 6 }) },
    {
      get(target, property) {
        if (property in target) return (target as Record<string | symbol, unknown>)[property];
        return () => undefined;
      }
    }
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function () {
    return context as unknown as CanvasRenderingContext2D;
  });
}

function player(name: string, team: TeamId, isBot: boolean) {
  return { name, team, isBot, stats: { kills: 12, unitsBuilt: 30, unitsLost: 8, buildingsLost: 2, creditsEarned: 4200 } };
}

function harness(options: { victory: boolean | null; online: boolean; viewerTeam?: TeamId }) {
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
    onExit: vi.fn(),
    onRestart: vi.fn(),
    onTogglePause: () => undefined,
    onToggleFullscreen: () => undefined,
    getAudioSettings: () => ({ sfxMuted: false, musicMuted: false, sfxVolume: 1, musicVolume: 1 }),
    setAudioSettings: () => undefined
  };
  const hud = new BattleHud(host, scene, callbacks);
  hud.showResults({
    victory: options.victory,
    durationSeconds: 425,
    players: [player("Havoc", 0, false), player("Vesper", 1, true)],
    viewerTeam: options.viewerTeam ?? 0,
    online: options.online
  });
  return { host, hud, callbacks };
}

function buttons(panel: Element): { label: string; className: string }[] {
  return [...panel.querySelectorAll("button")].map((node) => ({
    label: node.textContent ?? "",
    className: node.className
  }));
}

describe("results screen", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("states the verdict and the engagement length", () => {
    const { host } = harness({ victory: true, online: false });
    const panel = host.querySelector(".results-panel")!;
    expect(panel.querySelector(".modal-tag")?.textContent).toBe("MISSION ACCOMPLISHED");
    const title = panel.querySelector(".modal-title")!;
    expect(title.textContent).toBe("VICTORY");
    expect(title.classList.contains("victory")).toBe(true);
    // 425 s is seven minutes, not 425 seconds or 7:5.
    expect(panel.querySelector(".modal-copy")?.textContent).toBe("Engagement duration 7:05");
  });

  it("marks a draw as neither a win nor a loss", () => {
    const { host } = harness({ victory: null, online: false });
    const title = host.querySelector(".modal-title")!;
    expect(title.textContent).toBe("STALEMATE");
    expect(host.querySelector(".modal-tag")?.textContent).toBe("MISSION INCONCLUSIVE");
    expect(title.classList.contains("victory")).toBe(false);
    expect(title.classList.contains("defeat")).toBe(false);
  });

  it("marks a defeat, and puts the loss styling on the title", () => {
    const { host } = harness({ victory: false, online: false });
    const title = host.querySelector(".modal-title")!;
    expect(title.textContent).toBe("DEFEAT");
    expect(title.classList.contains("defeat")).toBe(true);
  });

  it("lists one row per player, with the viewer's own row marked", () => {
    const { host } = harness({ victory: true, online: true, viewerTeam: 1 });
    const rows = [...host.querySelectorAll(".results-row")];
    expect(rows).toHaveLength(2);
    expect(rows[0]?.classList.contains("own")).toBe(false);
    expect(rows[1]?.classList.contains("own")).toBe(true);
    // A bot is labelled as one: a commander deserves to know they beat the AI.
    expect(rows[1]?.textContent).toContain("Vesper (AI)");
    expect(rows[0]?.textContent).toContain("Havoc");
    expect(rows[0]?.querySelector(".results-name")?.textContent).toBe("Havoc");
    const stats = [...(rows[0]?.querySelectorAll(".results-stat") ?? [])].map((node) => node.textContent);
    expect(stats).toEqual(["12 kills", "30 built", "8 lost", "2 structures lost"]);
  });

  it("offers a rematch offline and routes both buttons to the controller", () => {
    const { host, callbacks } = harness({ victory: true, online: false });
    expect(buttons(host.querySelector(".results-panel")!)).toEqual([
      { label: "RUN IT AGAIN", className: "primary-button" },
      { label: "RETURN TO COMMAND", className: "ghost-button" }
    ]);
    // Scoped to the panel: the topbar and command card have their own buttons, and
    // clicking one of those by index would assert nothing about this screen.
    const [rematch, exit] = [...host.querySelectorAll(".results-panel button")] as HTMLButtonElement[];
    rematch.click();
    exit.click();
    expect(callbacks.onRestart).toHaveBeenCalledTimes(1);
    expect(callbacks.onExit).toHaveBeenCalledTimes(1);
  });

  it("does not offer a rematch of an online match", () => {
    const { host } = harness({ victory: false, online: true });
    const labels = buttons(host.querySelector(".results-panel")!).map((entry) => entry.label);
    expect(labels).toEqual(["RETURN TO COMMAND"]);
    // Leaving is the only way out, so it is the primary action.
    expect(buttons(host.querySelector(".results-panel")!)[0].className).toBe("primary-button");
  });

  it("cannot be dismissed by clicking the field behind it", () => {
    const { host } = harness({ victory: true, online: false });
    const overlay = host.querySelector(".overlay-screen:not(.hidden)")!;
    expect(overlay.querySelector(".results-panel")).not.toBeNull();
    overlay.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    // The scoreboard is the match's result: there is nowhere to go but back to the menu.
    expect(overlay.querySelector(".results-panel")).not.toBeNull();
    expect(overlay.classList.contains("hidden")).toBe(false);
  });

  it("hides again, and can be shown for a second match", () => {
    const { host, hud } = harness({ victory: true, online: false });
    const overlay = host.querySelector(".overlay-screen:not(.hidden)")!;
    hud.hideResults();
    expect(overlay.classList.contains("hidden")).toBe(true);
    hud.showResults({
      victory: false,
      durationSeconds: 60,
      players: [player("Nyx", 0, true)],
      viewerTeam: 0,
      online: false
    });
    expect(overlay.classList.contains("hidden")).toBe(false);
    // Rebuilt, not appended: a second match leaves no trace of the first.
    expect(overlay.querySelectorAll(".results-panel")).toHaveLength(1);
    expect(overlay.querySelector(".modal-title")?.textContent).toBe("DEFEAT");
    expect(overlay.querySelectorAll(".results-row")).toHaveLength(1);
  });
});
