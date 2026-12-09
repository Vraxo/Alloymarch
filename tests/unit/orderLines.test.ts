// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type * as THREE from "three";

/**
 * Regression cover for "we shouldn't be able to see the destination lines of
 * enemy units".
 *
 * Inspecting an enemy is deliberate: you get to read its hull, health and
 * weapon range. You must not get its *intent*. Order lines and job badges are
 * the player's own command overlay, so an enemy in the selection may keep its
 * ring and nothing else.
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

async function makeScene() {
  vi.stubGlobal("ResizeObserver", FakeObserver);
  const host = document.createElement("div");
  document.body.appendChild(host);
  Object.defineProperty(host, "clientWidth", { value: 800, configurable: true });
  Object.defineProperty(host, "clientHeight", { value: 600, configurable: true });
  const { BattleScene } = await import("../../src/battle/render3d/battleScene");
  const { createMap } = await import("../../src/game/map");
  const { createView } = await import("../../src/battle/viewState");
  const { spawnUnit } = await import("../../src/game/structures");
  const { createMatch } = await import("../../src/game/match");
  const { createSimContext } = await import("../../src/game/context");
  const { createNavGrid } = await import("../../src/game/pathfinding");

  const map = createMap(20261205, "dust-basin");
  const scene = new BattleScene(host, map, 0, "low");
  const match = createMatch({ seed: 7, players: [{ name: "a", team: 0 }, { name: "b", team: 1 }] });
  const ctx = createSimContext(match.state, createNavGrid(match.state.map));
  const spawn = match.state.map.spawns[1];
  const enemy = spawnUnit(ctx, 1, "tank", spawn.x + 200, spawn.y + 200);
  enemy.order.mode = "attack-move";
  enemy.order.goal = { x: enemy.x + 400, y: enemy.y + 400 };
  enemy.jobQueue = [{ type: "build", targetId: 999 }];
  const view = createView(match.state.map, 0, 0);
  // `createView` returns an empty map keyed by id; mirror what a snapshot
  // application would leave behind.
  (view as unknown as { entities: Map<number, typeof enemy> }).entities = new Map([[enemy.id, enemy]]);
  return { scene, view, enemy };
}

/** Vertices actually submitted for the destination lines, as drawRange. */
function lineVertices(scene: unknown): number {
  const lines = (scene as Record<string, unknown>).destinationLines as THREE.LineSegments;
  const geometry = lines.geometry as THREE.BufferGeometry;
  return geometry.drawRange.count;
}

describe("enemy order lines", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("draws no destination line for an inspected enemy", async () => {
    const { scene, view, enemy } = await makeScene();
    // Selection rings attach to existing visuals, which `sync` creates.
    scene.sync(view, 0.05);
    scene.setSelection(new Set([enemy.id]));
    scene.sync(view, 0.05);
    expect(lineVertices(scene)).toBe(0);
    scene.dispose();
  });

  it("still draws them for the viewer's own selected unit", async () => {
    // The check above must not pass simply because the overlay is dead: give
    // the viewer a unit with the same order and confirm the line is drawn.
    const { scene, view, enemy } = await makeScene();
    const own = { ...enemy, id: enemy.id + 1, team: 0, ownerId: 0 } as typeof enemy;
    own.order = { mode: "move", goal: { x: own.x + 300, y: own.y }, targetId: null, nextRepathAt: 0 };
    own.jobQueue = [];
    (view as unknown as { entities: Map<number, typeof enemy> }).entities.set(own.id, own);
    scene.sync(view, 0.05);
    scene.setSelection(new Set([own.id]));
    scene.sync(view, 0.05);
    expect(lineVertices(scene)).toBeGreaterThan(0);
    scene.dispose();
  });

  it("gates the order overlay on team in the renderer source", () => {
    // The scene-level assertions above are the real check, but a scene needs a
    // GPU mock to build; this pins the guard itself so a future refactor cannot
    // quietly drop the team test while keeping the overlay working.
    const source = readFileSync(resolve(__dirname, "../../src/battle/render3d/battleScene.ts"), "utf8");
    const method = source.slice(source.indexOf("private updateDestinationLines"));
    const body = method.slice(0, method.indexOf("\n  }"));
    expect(body).toContain("entity.team !== view.viewerTeam");
  });
});
