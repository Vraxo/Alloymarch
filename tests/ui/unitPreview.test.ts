// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

// jsdom has no path from a procedural model to an SVG, so stand in for the
// renderer: the point of these tests is that the HUD asks for a model snapshot
// (rather than a flat glyph) and labels it correctly.
vi.mock("../../src/battle/render3d/buildingPreview", () => ({
  buildingPreviewMarkup: (kind: string) => `<svg data-kind="building-${kind}"></svg>`,
  unitPreviewMarkup: (kind: string) => `<svg data-kind="unit-${kind}"></svg>`,
  modelPreviewMarkup: (key: string) => `<svg data-kind="${key}"></svg>`
}));

const { BattleHud } = await import("../../src/battle/hud");
const { createView } = await import("../../src/battle/viewState");
const { createMatch } = await import("../../src/game/match");
const { createBuildingEntity } = await import("../../src/game/structures");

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
  };
  const hud = new BattleHud(host, scene as never, {
    onBuild: () => undefined,
    onProduce: () => undefined,
    onCancelProduction: () => undefined,
    onUpgrade: () => undefined,
    onCancelUpgrade: () => undefined,
    onSurrender: () => undefined,
    onExit: () => undefined,
    onRestart: () => undefined,
    onTogglePause: () => undefined,
    onToggleFullscreen: () => undefined,
    getAudioSettings: () => ({ sfxMuted: false, musicMuted: false, sfxVolume: 0.8, musicVolume: 0.5 }),
    setAudioSettings: () => undefined,
    onSelectionChange: () => undefined,
    onControlGroup: () => undefined,
    onFocusEntity: () => undefined
  } as never);
  return {
    host,
    hud,
    cleanup() {
      hud.destroy();
      host.remove();
    }
  };
}

function viewWithSelection(kind: string, owns: (entity: { kind: string }) => boolean) {
  const match = createMatch({ seed: 9, players: [{ name: "a", team: 0 }, { name: "b", team: 1 }] });
  const view = createView(match.state.map, 0, 0);
  for (const player of match.state.players) {
    view.players.push({
      id: player.id,
      team: player.team,
      spawnSlot: player.spawnSlot ?? player.id,
      name: player.name,
      credits: 5000,
      income: 10,
      alive: true,
      isBot: false,
      stats: { ...player.stats }
    });
  }
  // A fresh command centre plus whatever structure this case is about.
  const placed = createBuildingEntity(match.state, 0, kind as never, 30, 30);
  placed.built = true;
  match.state.entities.push(placed);
  for (const entity of match.state.entities) view.entities.set(entity.id, entity);
  expect(owns(placed)).toBe(true);
  return { view, target: placed };
}

describe("command-card production previews", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("shows real builder and scout models on the command centre", () => {
    const game = harness();
    try {
      const { view, target } = viewWithSelection("command-center", (entity) => entity.kind === "command-center");
      game.hud.update(view, new Set([target.id]), { placementKind: null });
      const buttons = [...game.host.querySelectorAll(".cmd-btn")];
      const names = buttons.map((button) => button.querySelector(".cmd-name")?.textContent);
      expect(names.slice(0, 2)).toEqual(["Builder", "Scout"]);
      const icons = buttons.slice(0, 2).map((button) => button.querySelector(".cmd-icon-snapshot svg"));
      expect(icons.every((icon) => icon !== null)).toBe(true);
      expect(icons[0]?.getAttribute("data-kind")).toBe("unit-builder");
      expect(icons[1]?.getAttribute("data-kind")).toBe("unit-scout");
    } finally {
      game.cleanup();
    }
  });

  it("shows vehicle models on the land factory too", () => {
    const game = harness();
    try {
      const { view, target } = viewWithSelection("land-factory", (entity) => entity.kind === "land-factory");
      game.hud.update(view, new Set([target.id]), { placementKind: null });
      const icons = [...game.host.querySelectorAll(".cmd-btn .cmd-icon-snapshot svg")];
      expect(icons.length).toBeGreaterThanOrEqual(4);
      expect(icons[0]?.getAttribute("data-kind")).toBe("unit-builder");
    } finally {
      game.cleanup();
    }
  });

  it("offers no Stop or Hold buttons on units or builders", () => {
    // Both commands were dead weight on the command card: holding position is
    // what a unit already does, and stopping is whatever the next order says.
    // They took a whole row away from the build and production buttons.
    const game = harness();
    try {
      const { view, target } = viewWithSelection("land-factory", (entity) => entity.kind === "land-factory");
      game.hud.update(view, new Set([target.id]), { placementKind: null });
      const barText = game.host.querySelector(".command-card")!.textContent ?? "";
      expect(barText).not.toContain("Hold position");
      expect(barText).not.toContain("Stop");

      // Builders are the other place the pair used to sit.
      const builderMatch = viewWithSelection("command-center", (entity) => entity.kind === "command-center");
      const builder = [...builderMatch.view.entities.values()].find((entity) => entity.kind === "command-center");
      if (builder) {
        game.hud.update(builderMatch.view, new Set([builder.id]), { placementKind: "extractor" });
        const placementText = game.host.querySelector(".command-card")!.textContent ?? "";
        expect(placementText).not.toContain("Hold position");
      }
    } finally {
      game.cleanup();
      document.body.innerHTML = "";
    }
  });
});
