// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { BattleInput, type InputOptions } from "../../src/battle/input";
import type { MouseScheme } from "../../src/app/controlSettings";
import type { BattleScene } from "../../src/battle/render3d/battleScene";
import type { BattleHud } from "../../src/battle/hud";
import type { BuildingState, Command, EntityState, MatchMap, TeamId, UnitKind, UnitState } from "../../src/game/types";
import { createMap } from "../../src/game/map";

function fakeMap(): MatchMap {
  return createMap(123, "dust-basin");
}

function builder(id: number, team: TeamId, kind: UnitKind = "builder", x = 300, y = 300): UnitState {
  return {
    category: "unit",
    id,
    kind,
    ownerId: team,
    team,
    x,
    y,
    hp: 170,
    maxHp: 170,
    radius: 18,
    vision: 400,
    facing: 0,
    aim: 0,
    cooldown: 0,
    kills: 0,
    order: { mode: "idle", targetId: null, goal: null, nextRepathAt: 0 },
    jobQueue: [],
    path: [],
    prevX: x,
    prevY: y,
    createdAt: 0,
    lastDamageAt: -99
  };
}

function unfinishedBuilding(id: number, team: TeamId, hp: number, built: boolean): BuildingState {
  return {
    category: "building",
    id,
    kind: "land-factory",
    ownerId: team,
    team,
    x: 500,
    y: 300,
    hp,
    maxHp: 900,
    radius: 42,
    vision: 300,
    facing: 0,
    cooldown: 0,
    kills: 0,
    level: 1,
    built,
    buildProgress: built ? 1 : 0.4,
    footprint: { w: 3, h: 3 },
    queue: [],
    upgrade: null,
    rally: null,
    createdAt: 0,
    lastDamageAt: -99
  };
}

function harness(units: EntityState[], mouseScheme: MouseScheme = "right-orders") {
  const host = document.createElement("div");
  document.body.appendChild(host);
  host.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  const canvas = document.createElement("canvas");
  host.appendChild(canvas);
  const minimap = document.createElement("canvas");
  host.appendChild(minimap);

  const issued: Command[] = [];
  let pickedId: number | null = null;
  const entities = new Map(units.map((entity) => [entity.id, entity]));
  const selection = new Set<number>();

  const scene = {
    renderer: { domElement: canvas },
    screenToWorld: (x: number, y: number) => ({ x, y }),
    worldToScreen: () => ({ x: 0, y: 0 }),
    pickEntity: () => pickedId,
    updatePointer: () => undefined,
    setPlacement: () => undefined,
    setGhostValidity: () => undefined,
    focus: () => undefined,
    panByWorld: () => undefined,
    zoom: 1,
    zoomBy: () => undefined,
    ghostAnchor: null,
    update: () => undefined
  } as unknown as BattleScene;

  const hud = {
    minimapElement: minimap,
    minimapWorldPoint: () => ({ x: 0, y: 0 }),
    setDragRect: () => undefined,
    showToast: () => undefined
  } as unknown as BattleHud;

  const options: InputOptions = {
    container: host,
    scene,
    hud,
    getView: () => ({
      map: fakeMap(),
      // Everything is visible in this fixture so enemy picking can be tested.
      visible: new Uint8Array(fakeMap().width * fakeMap().height).fill(2),
      viewerTeam: 0,
      viewerPlayerId: 0,
      fogMode: "los",
      tick: 0,
      time: 0,
      phase: "playing" as const,
      winnerTeam: null,
      players: [],
      entities,
      knownBuildings: new Map(),
      projectiles: [],
      effects: [],
      events: [],
      explored: new Uint8Array(0),
      fogDirty: false,
      lastSnapshotAt: 0
    }),
    getSelection: () => selection,
    setSelection: (ids) => {
      selection.clear();
      for (const id of ids) selection.add(id);
    },
    getPlacement: () => null,
    setPlacement: () => undefined,
    issue: (command) => issued.push(command),
    isOnline: false,
    edgeScroll: false,
    mouseScheme,
    onTogglePause: () => undefined,
    onMute: () => undefined,
    onFocusAlert: () => undefined
  };

  const input = new BattleInput(options);
  const clickButton = (type: "pointerdown" | "pointerup", x: number, y: number, button: number): void => {
    canvas.dispatchEvent(new MouseEvent(type, { button, clientX: x, clientY: y, bubbles: true }));
  };
  const click = (type: "pointerdown" | "pointerup", x: number, y: number): void => {
    clickButton(type, x, y, 0);
  };
  const clickShift = (type: "pointerdown" | "pointerup", x: number, y: number): void => {
    canvas.dispatchEvent(new MouseEvent(type, { button: 0, clientX: x, clientY: y, shiftKey: true, bubbles: true }));
  };
  return {
    input,
    canvas,
    issued,
    selection,
    pick(id: number | null) {
      pickedId = id;
    },
    click,
    clickShift,
    rightClick(x: number, y: number) {
      clickButton("pointerdown", x, y, 2);
    },
    rightClickFull(x: number, y: number) {
      clickButton("pointerdown", x, y, 2);
      clickButton("pointerup", x, y, 2);
    },
    cleanup() {
      input.dispose();
      host.remove();
    }
  };
}

describe("battle input", () => {
  it("left-click selects a builder, then left-click on empty ground clears it", () => {
    const unit = builder(7, 0);
    const game = harness([unit]);
    try {
      game.pick(7);
      game.click("pointerdown", 400, 300);
      game.click("pointerup", 400, 300);
      expect(game.selection.has(7)).toBe(true);
      expect(game.issued).toHaveLength(0);

      game.pick(null);
      game.click("pointerdown", 640, 420);
      game.click("pointerup", 640, 420);
      expect(game.issued).toHaveLength(0);
      expect(game.selection.size).toBe(0);
    } finally {
      game.cleanup();
    }
  });

  it("selects an enemy for inspection without issuing an order", () => {
    const enemy = builder(12, 1);
    const game = harness([enemy]);
    try {
      game.pick(12);
      game.click("pointerdown", 400, 300);
      game.click("pointerup", 400, 300);
      expect(game.selection.has(12)).toBe(true);
      expect(game.issued).toHaveLength(0);

      game.rightClick(640, 420);
      expect(game.issued).toHaveLength(0);
    } finally {
      game.cleanup();
    }
  });

  it("marks shift-click engineering jobs as queued", () => {
    const unit = builder(14, 0);
    const site = unfinishedBuilding(15, 0, 400, false);
    const game = harness([unit, site]);
    try {
      game.pick(14);
      game.click("pointerdown", 400, 300);
      game.click("pointerup", 400, 300);
      expect(game.selection.has(14)).toBe(true);

      game.pick(15);
      game.clickShift("pointerdown", 500, 300);
      game.clickShift("pointerup", 500, 300);
      expect(game.issued).toHaveLength(1);
      expect(game.issued[0]).toMatchObject({
        type: "assist-build",
        playerId: 0,
        builderIds: [14],
        buildingId: 15,
        queue: true
      });
    } finally {
      game.cleanup();
    }
  });

  it("routes Escape to the controller when it owns the pause menu", () => {
    const unit = builder(19, 0);
    const game = harness([unit]);
    let escapes = 0;
    try {
      game.pick(19);
      game.click("pointerdown", 400, 300);
      game.click("pointerup", 400, 300);
      game.input.setEscapeHandler(() => {
        escapes += 1;
      });

      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(escapes).toBe(1);
      // The controller decides what to cancel; input leaves the selection be.
      expect(game.selection.has(19)).toBe(true);
    } finally {
      game.cleanup();
    }
  });

  it("clears the selection with Escape", () => {
    const unit = builder(9, 0);
    const game = harness([unit]);
    try {
      game.pick(9);
      game.click("pointerdown", 400, 300);
      game.click("pointerup", 400, 300);
      expect(game.selection.has(9)).toBe(true);

      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(game.selection.size).toBe(0);
      expect(game.issued).toHaveLength(0);
    } finally {
      game.cleanup();
    }
  });

  it("keeps movement on the right mouse button", () => {
    const unit = builder(8, 0);
    const game = harness([unit]);
    try {
      game.pick(8);
      game.click("pointerdown", 400, 300);
      game.click("pointerup", 400, 300);
      expect(game.selection.has(8)).toBe(true);

      game.pick(null);
      game.rightClick(640, 420);
      expect(game.issued).toEqual([
        { playerId: 0, type: "move", unitIds: [8], x: 640, y: 420, attackMove: false }
      ]);
      expect(game.selection.has(8)).toBe(true);
    } finally {
      game.cleanup();
    }
  });

  it("double-clicking a unit selects every on-screen unit of that kind", () => {
    const first = builder(11, 0);
    const second = builder(12, 0);
    const game = harness([first, second]);
    try {
      // The double-click window is 360 ms of wall clock, so the clicks are
      // driven by a clock the test owns. Reading the real one made this pass or
      // fail on how busy the machine was: under load the second click landed
      // outside the window and selected only one unit.
      let now = 10_000;
      const clock = vi.spyOn(performance, "now").mockImplementation(() => now);

      game.pick(11);
      game.click("pointerdown", 400, 300);
      game.click("pointerup", 400, 300);
      expect([...game.selection]).toEqual([11]);

      // A second click on another unit of the same kind also fans out to all.
      now += 120;
      game.pick(12);
      game.click("pointerdown", 400, 300);
      game.click("pointerup", 400, 300);
      expect([...game.selection].sort()).toEqual([11, 12]);
      expect(game.issued).toHaveLength(0);
      clock.mockRestore();
    } finally {
      game.cleanup();
    }
  });

  it("treats a slow second click as a fresh selection, not a double click", () => {
    // The other half of the window: two clicks a second apart are two clicks.
    const first = builder(11, 0);
    const second = builder(12, 0);
    const game = harness([first, second]);
    try {
      let now = 20_000;
      const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      game.pick(11);
      game.click("pointerdown", 400, 300);
      game.click("pointerup", 400, 300);
      now += 1000;
      game.pick(12);
      game.click("pointerdown", 400, 300);
      game.click("pointerup", 400, 300);
      expect([...game.selection]).toEqual([12]);
      clock.mockRestore();
    } finally {
      game.cleanup();
    }
  });

  it("sends a selected builder to assist an unfinished friendly structure", () => {
    const unit = builder(21, 0);
    const site = unfinishedBuilding(30, 0, 900, false);
    const game = harness([unit, site]);
    try {
      game.pick(21);
      game.click("pointerdown", 400, 300);
      game.click("pointerup", 400, 300);
      game.issued.length = 0;

      game.pick(30);
      game.click("pointerdown", 520, 310);
      game.click("pointerup", 520, 310);
      expect(game.issued).toEqual([{ playerId: 0, type: "assist-build", builderIds: [21], buildingId: 30 }]);
      expect(game.selection.has(21)).toBe(true);
    } finally {
      game.cleanup();
    }
  });

  it("deselects a selected factory when left-clicking the ground", () => {
    const factory = unfinishedBuilding(41, 0, 1600, true);
    const game = harness([factory]);
    try {
      game.pick(41);
      game.click("pointerdown", 520, 310);
      game.click("pointerup", 520, 310);
      expect(game.selection.has(41)).toBe(true);

      game.pick(null);
      game.click("pointerdown", 700, 460);
      game.click("pointerup", 700, 460);
      expect(game.issued).toHaveLength(0);
      expect(game.selection.size).toBe(0);
    } finally {
      game.cleanup();
    }
  });

  it("sets a selected factory's destination only with a right click", () => {
    const factory = unfinishedBuilding(42, 0, 1600, true);
    const game = harness([factory]);
    try {
      game.pick(42);
      game.click("pointerdown", 520, 310);
      game.click("pointerup", 520, 310);
      expect(game.selection.has(42)).toBe(true);

      game.pick(null);
      game.rightClick(700, 460);
      expect(game.issued).toEqual([{ playerId: 0, type: "set-rally", buildingId: 42, x: 700, y: 460 }]);
      expect(game.selection.has(42)).toBe(true);
    } finally {
      game.cleanup();
    }
  });

  it("sends a selected builder to repair a damaged friendly structure", () => {
    const unit = builder(22, 0);
    const structure = unfinishedBuilding(31, 0, 420, true);
    const game = harness([unit, structure]);
    try {
      game.pick(22);
      game.click("pointerdown", 400, 300);
      game.click("pointerup", 400, 300);
      game.issued.length = 0;

      game.pick(31);
      game.click("pointerdown", 520, 310);
      game.click("pointerup", 520, 310);
      expect(game.issued).toEqual([{ playerId: 0, type: "repair", builderIds: [22], targetId: 31 }]);
    } finally {
      game.cleanup();
    }
  });

  it("does not issue a move when the click was a box-selection drag", () => {
    const unit = builder(9, 0);
    const game = harness([unit]);
    try {
      game.pick(9);
      game.click("pointerdown", 400, 300);
      game.click("pointerup", 400, 300);
      game.issued.length = 0;

      game.pick(null);
      game.click("pointerdown", 200, 200);
      game.canvas.dispatchEvent(new MouseEvent("pointermove", { button: 0, clientX: 400, clientY: 360, bubbles: true }));
      game.click("pointerup", 400, 360);
      expect(game.issued).toHaveLength(0);
    } finally {
      game.cleanup();
    }
  });


  it("keeps the command group selected when an enemy is clicked", () => {
    const scout = builder(9, 0, "scout", 300, 300);
    const enemy = builder(10, 1, "tank", 620, 320);
    const game = harness([scout, enemy]);
    try {
      game.pick(9);
      game.click("pointerdown", 300, 300);
      game.click("pointerup", 300, 300);

      game.pick(10);
      game.click("pointerdown", 620, 320);
      game.click("pointerup", 620, 320);
      expect(game.selection.has(9)).toBe(true);
      expect(game.selection.has(10)).toBe(false);
      expect(game.issued).toHaveLength(0);
    } finally {
      game.cleanup();
    }
  });

  it("orders a selected scout to attack a clicked enemy", () => {
    const scout = builder(9, 0, "scout", 300, 300);
    const enemy = builder(10, 1, "tank", 620, 320);
    const game = harness([scout, enemy]);
    try {
      game.pick(9);
      game.click("pointerdown", 300, 300);
      game.click("pointerup", 300, 300);
      expect(game.selection.has(9)).toBe(true);

      game.pick(10);
      game.rightClick(620, 320);
      expect(game.issued).toEqual([
        { playerId: 0, type: "attack", unitIds: [9], targetId: 10 }
      ]);
    } finally {
      game.cleanup();
    }
  });

  it("moves an unarmed engineer toward a clicked enemy instead of ignoring it", () => {
    const engineer = builder(9, 0, "builder", 300, 300);
    const enemy = builder(10, 1, "tank", 620, 320);
    const game = harness([engineer, enemy]);
    try {
      game.pick(9);
      game.click("pointerdown", 300, 300);
      game.click("pointerup", 300, 300);

      game.pick(10);
      game.rightClick(620, 320);
      expect(game.issued).toEqual([
        { playerId: 0, type: "move", unitIds: [9], x: 620, y: 320 }
      ]);
    } finally {
      game.cleanup();
    }
  });

  it("uses the right button for selection and the left for orders when swapped", () => {
    const unit = builder(9, 0);
    const game = harness([unit], "left-orders");
    try {
      game.pick(9);
      game.rightClickFull(400, 300);
      expect(game.selection.has(9)).toBe(true);
      expect(game.issued).toHaveLength(0);

      game.pick(null);
      game.click("pointerdown", 640, 420);
      game.click("pointerup", 640, 420);
      expect(game.issued).toEqual([{ playerId: 0, type: "move", unitIds: [9], x: 640, y: 420, attackMove: false }]);

      game.rightClickFull(700, 460);
      expect(game.selection.size).toBe(0);
    } finally {
      game.cleanup();
    }
  });
});
