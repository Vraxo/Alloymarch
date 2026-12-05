// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { BattleInput, type InputOptions } from "../../src/battle/input";
import type { BattleScene } from "../../src/battle/render3d/battleScene";
import type { BattleHud } from "../../src/battle/hud";
import type { Command, MatchMap, TeamId, UnitState } from "../../src/game/types";
import { createMap } from "../../src/game/map";

function fakeMap(): MatchMap {
  return createMap(123, "dust-basin");
}

function builder(id: number, team: TeamId): UnitState {
  return {
    category: "unit",
    id,
    kind: "builder",
    ownerId: team,
    team,
    x: 300,
    y: 300,
    hp: 170,
    maxHp: 170,
    radius: 18,
    vision: 400,
    facing: 0,
    cooldown: 0,
    kills: 0,
    order: { mode: "idle", targetId: null, goal: null, nextRepathAt: 0 },
    path: [],
    prevX: 300,
    prevY: 300,
    createdAt: 0,
    lastDamageAt: -99
  };
}

function harness(units: UnitState[]) {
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
      viewerTeam: 0,
      viewerPlayerId: 0,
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
      visible: new Uint8Array(0),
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
    onTogglePause: () => undefined,
    onMute: () => undefined,
    onFocusAlert: () => undefined
  };

  const input = new BattleInput(options);
  const click = (type: "pointerdown" | "pointerup", x: number, y: number): void => {
    canvas.dispatchEvent(new MouseEvent(type, { button: 0, clientX: x, clientY: y, bubbles: true }));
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
    cleanup() {
      input.dispose();
      host.remove();
    }
  };
}

describe("battle input", () => {
  it("left-click selects a builder, then left-click on the ground moves it", () => {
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
      expect(game.issued).toHaveLength(1);
      expect(game.issued[0]).toMatchObject({ type: "move", playerId: 0, unitIds: [7], x: 640, y: 420 });
      expect(game.selection.has(7)).toBe(true);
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
});
