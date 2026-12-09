// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { BattleInput, type InputOptions } from "../../src/battle/input";
import type { BattleScene } from "../../src/battle/render3d/battleScene";
import type { BattleHud } from "../../src/battle/hud";
import type { Command, EntityState, MatchMap, TeamId, UnitState } from "../../src/game/types";
import { createMap } from "../../src/game/map";

function fakeMap(): MatchMap {
  return createMap(321, "dust-basin");
}

function unit(id: number, team: TeamId, x: number, y: number): UnitState {
  return {
    category: "unit",
    id,
    kind: "scout",
    ownerId: team,
    team,
    x,
    y,
    hp: 120,
    maxHp: 120,
    radius: 14,
    vision: 380,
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

/**
 * jsdom has no TouchEvent constructor, so gestures are synthesised as plain
 * events carrying a `touches` list. That is enough: the handler only reads
 * clientX/clientY/identifier.
 */
function touchEvent(type: string, points: { x: number; y: number }[]): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const touches = points.map((point, index) => ({
    identifier: index,
    clientX: point.x,
    clientY: point.y
  }));
  Object.assign(event, {
    touches: type === "touchend" ? [] : touches,
    changedTouches: touches,
    targetTouches: touches
  });
  return event;
}

function setup(options: { pickedId?: number | null; selection?: number[]; enemyIds?: number[] } = {}) {
  const map = fakeMap();
  const host = document.createElement("div");
  const canvas = document.createElement("canvas");
  const minimap = document.createElement("div");
  host.appendChild(canvas);
  document.body.append(host, minimap);

  const mine = [unit(1, 0, 300, 300), unit(2, 0, 420, 300)];
  const theirs = (options.enemyIds ?? []).map((id) => unit(id, 1, 900, 900));
  const entities = new Map<number, EntityState>();
  for (const entity of [...mine, ...theirs]) entities.set(entity.id, entity);

  const selection = new Set<number>(options.selection ?? []);
  const issued: Command[] = [];
  const panned: { dx: number; dy: number }[] = [];
  let zoom = 1;
  let pickedId: number | null = options.pickedId ?? null;

  const scene = {
    quality: { tier: "low" as const, maxSimSteps: 2 },
    renderer: { domElement: canvas },
    screenToWorld: (x: number, y: number) => ({ x, y }),
    worldToScreen: () => ({ x: 0, y: 0 }),
    pickEntity: () => pickedId,
    updatePointer: () => undefined,
    setPlacement: () => undefined,
    setGhostValidity: () => undefined,
    focus: () => undefined,
    panByWorld: (dx: number, dy: number) => panned.push({ dx, dy }),
    get zoom() {
      return zoom;
    },
    zoomBy: (factor: number) => {
      zoom *= factor;
    },
    applyQuality: () => undefined,
    ghostAnchor: null,
    update: () => undefined
  } as unknown as BattleScene;

  const hud = {
    minimapElement: minimap,
    minimapWorldPoint: () => ({ x: 0, y: 0 }),
    setDragRect: () => undefined,
    showToast: () => undefined
  } as unknown as BattleHud;

  const inputOptions: InputOptions = {
    container: host,
    scene,
    hud,
    getView: () => ({
      map,
      visible: new Uint8Array(map.width * map.height).fill(2),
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
    mouseScheme: "right-orders",
    onTogglePause: () => undefined,
    onMute: () => undefined,
    onFocusAlert: () => undefined
  };

  const input = new BattleInput(inputOptions);
  return {
    input,
    canvas,
    host,
    selection,
    issued,
    panned,
    setPicked: (id: number | null) => {
      pickedId = id;
    },
    getZoom: () => zoom,
    dispose: () => {
      input.dispose();
      host.remove();
      minimap.remove();
    }
  };
}

describe("touch input", () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  it("disables browser panning on the canvas", () => {
    const harness = setup();
    cleanups.push(harness.dispose);
    expect(harness.canvas.style.touchAction).toBe("none");
  });

  it("taps to select a friendly unit", () => {
    const harness = setup({ pickedId: 1, selection: [] });
    cleanups.push(harness.dispose);
    harness.canvas.dispatchEvent(touchEvent("touchstart", [{ x: 100, y: 100 }]));
    harness.canvas.dispatchEvent(touchEvent("touchend", [{ x: 100, y: 100 }]));
    expect([...harness.selection]).toEqual([1]);
    expect(harness.issued).toHaveLength(0);
  });

  it("taps empty ground with units selected to move them", () => {
    const harness = setup({ selection: [1, 2] });
    cleanups.push(harness.dispose);
    harness.canvas.dispatchEvent(touchEvent("touchstart", [{ x: 640, y: 480 }]));
    harness.canvas.dispatchEvent(touchEvent("touchend", [{ x: 640, y: 480 }]));
    expect(harness.issued).toHaveLength(1);
    const order = harness.issued[0];
    expect(order.type).toBe("move");
    expect(order.playerId).toBe(0);
    // The tap definitely reached the gameplay layer with a real target.
    expect(order).toMatchObject({ type: "move", unitIds: [1, 2] });
  });

  it("taps an enemy with units selected to attack it", () => {
    const harness = setup({ selection: [1], enemyIds: [9], pickedId: 9 });
    cleanups.push(harness.dispose);
    harness.canvas.dispatchEvent(touchEvent("touchstart", [{ x: 900, y: 900 }]));
    harness.canvas.dispatchEvent(touchEvent("touchend", [{ x: 900, y: 900 }]));
    expect(harness.issued).toHaveLength(1);
    // Tapping an enemy issues the attack command, not a ground move.
    expect(harness.issued[0].type).toBe("attack");
    if (harness.issued[0].type === "attack") {
      expect(harness.issued[0].targetId).toBe(9);
      expect(harness.issued[0].unitIds).toEqual([1]);
    }
  });

  it("drags one finger to pan without issuing an order", () => {
    const harness = setup({ selection: [1] });
    cleanups.push(harness.dispose);
    harness.canvas.dispatchEvent(touchEvent("touchstart", [{ x: 200, y: 200 }]));
    harness.canvas.dispatchEvent(touchEvent("touchmove", [{ x: 240, y: 230 }]));
    harness.canvas.dispatchEvent(touchEvent("touchmove", [{ x: 300, y: 260 }]));
    harness.canvas.dispatchEvent(touchEvent("touchend", [{ x: 300, y: 260 }]));
    expect(harness.panned.length).toBeGreaterThan(0);
    expect(harness.issued).toHaveLength(0);
  });

  it("cancels the long press once the finger starts panning", () => {
    vi.useFakeTimers();
    const harness = setup({ selection: [1] });
    cleanups.push(harness.dispose);
    harness.canvas.dispatchEvent(touchEvent("touchstart", [{ x: 300, y: 300 }]));
    harness.canvas.dispatchEvent(touchEvent("touchmove", [{ x: 360, y: 360 }]));
    vi.advanceTimersByTime(600);
    harness.canvas.dispatchEvent(touchEvent("touchend", [{ x: 360, y: 360 }]));
    // Panning only; no order was issued by the cancelled timer.
    expect(harness.issued).toHaveLength(0);
    expect(harness.panned.length).toBeGreaterThan(0);
  });

  it("pinches with two fingers to zoom", () => {
    const harness = setup();
    cleanups.push(harness.dispose);
    harness.canvas.dispatchEvent(touchEvent("touchstart", [{ x: 100, y: 100 }, { x: 200, y: 100 }]));
    harness.canvas.dispatchEvent(touchEvent("touchmove", [{ x: 60, y: 100 }, { x: 240, y: 100 }]));
    harness.canvas.dispatchEvent(touchEvent("touchend", [{ x: 60, y: 100 }]));
    // Separation grew from 100 to 180, so the camera zoomed in.
    expect(harness.getZoom()).toBeGreaterThan(1);
  });

  it("long-presses to fire the context order instead of a tap", () => {
    vi.useFakeTimers();
    const harness = setup({ selection: [1] });
    cleanups.push(harness.dispose);
    harness.canvas.dispatchEvent(touchEvent("touchstart", [{ x: 700, y: 700 }]));
    // Held still: the long-press timer fires the right-button order.
    vi.advanceTimersByTime(500);
    expect(harness.issued).toHaveLength(1);
    expect(harness.issued[0].type).toBe("move");
    // Lifting the finger afterwards must not issue a second order; a long press
    // is a complete gesture on its own.
    harness.canvas.dispatchEvent(touchEvent("touchend", [{ x: 700, y: 700 }]));
    expect(harness.issued).toHaveLength(1);
  });
});
