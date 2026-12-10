// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as THREE from "three";

/**
 * Regression cover for "units and buildings still have some click shape that
 * doesn't exactly match whether the mouse click is truly hitting them".
 *
 * Picking used to be a guessed box: the unit's radius wide, centred at a fixed
 * assumed model height (10 px for a tank, 20 for a building, the flight height
 * for aircraft). Real models do not fit that box — a command centre's mast
 * stands well above its footprint, a tank's turret sits above its hull — so a
 * click that visibly landed on a model could miss it, and a click in empty air
 * beside it could hit. These tests pin the replacement: a click is a ray against
 * the actual meshes.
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

const WIDTH = 1600;
const HEIGHT = 900;

async function makeScene() {
  vi.stubGlobal("ResizeObserver", FakeObserver);
  const host = document.createElement("div");
  document.body.appendChild(host);
  Object.defineProperty(host, "clientWidth", { value: WIDTH, configurable: true });
  Object.defineProperty(host, "clientHeight", { value: HEIGHT, configurable: true });
  const { BattleScene } = await import("../../src/battle/render3d/battleScene");
  const { createMap } = await import("../../src/game/map");
  const map = createMap(20261205, "dust-basin");
  const scene = new BattleScene(host, map, 0, "low");
  scene.renderer.domElement.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: WIDTH, height: HEIGHT, right: WIDTH, bottom: HEIGHT, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  return { scene, host };
}

/** Let `sync` build the visuals for these entities, then frame the camera. */
function mount(scene: Awaited<ReturnType<typeof makeScene>>["scene"], view: unknown, focus: { x: number; y: number }) {
  scene.focus(focus);
  scene.sync(view as never, 1 / 60);
  return scene;
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("click accuracy", () => {
  it("hits a tank on its turret, above the ground footprint", async () => {
    const { scene } = await makeScene();
    const { createMatch } = await import("../../src/game/match");
    const { createSimContext } = await import("../../src/game/context");
    const { createNavGrid } = await import("../../src/game/pathfinding");
    const { spawnUnit } = await import("../../src/game/structures");
    const { createView } = await import("../../src/battle/viewState");
    const match = createMatch({ seed: 7, players: [{ name: "a", team: 0 }, { name: "b", team: 1 }] });
    const ctx = createSimContext(match.state, createNavGrid(match.state.map));
    const spawn = match.state.map.spawns[0];
    const tank = spawnUnit(ctx, 0, "tank", spawn.x + 400, spawn.y + 400);
    const view = createView(match.state.map, 0, 0);
    (view as unknown as { entities: Map<number, typeof tank> }).entities = new Map([[tank.id, tank]]);
    mount(scene, view, { x: tank.x, y: tank.y });

    const visual = (scene as unknown as { entities: Map<number, { height: number; modelTop: number; group: THREE.Object3D }> }).entities.get(tank.id)!;
    // Half way up the model's *measured* height, not the fixed "10" the old
    // picking code assumed.
    expect(visual.modelTop).toBeGreaterThan(0);
    const hitPoint = scene.worldToScreen(tank.x, tank.y, visual.modelTop * 0.5);

    // Count real mesh hits at that pixel, so this cannot pass through the halo.
    // The matrix refresh mirrors what the picker has to do for a click that
    // arrives between frames.
    const three = await import("three");
    const internals = scene as unknown as { camera: THREE.Camera };
    const bounds = scene.renderer.domElement.getBoundingClientRect();
    visual.group.updateMatrixWorld(true);
    const probe = new three.Raycaster();
    probe.setFromCamera(
      new three.Vector2((hitPoint.x / bounds.width) * 2 - 1, -(hitPoint.y / bounds.height) * 2 + 1),
      internals.camera
    );
    expect(probe.intersectObject(visual.group, true).length).toBeGreaterThan(0);
    expect(scene.pickEntity(hitPoint.x, hitPoint.y, [tank])).toBe(tank.id);

    // And a click well clear of the model must not hit it.
    const missPoint = scene.worldToScreen(tank.x + 260, tank.y + 260, visual.modelTop * 0.5);
    expect(scene.pickEntity(missPoint.x, missPoint.y, [tank])).toBeNull();
    scene.dispose();
  });

  it("hits a command centre on its tall mast, not only on its footprint", async () => {
    const { scene } = await makeScene();
    const { createMatch } = await import("../../src/game/match");
    const { createBuildingEntity } = await import("../../src/game/structures");
    const { createView } = await import("../../src/battle/viewState");
    const { createSimContext } = await import("../../src/game/context");
    const { createNavGrid } = await import("../../src/game/pathfinding");
    const match = createMatch({ seed: 7, players: [{ name: "a", team: 0 }, { name: "b", team: 1 }] });
    const ctx = createSimContext(match.state, createNavGrid(match.state.map));
    const centre = createBuildingEntity(match.state, 0, "command-center", 10, 8);
    centre.built = true;
    ctx.state.entities.push(centre);
    ctx.byId.set(centre.id, centre);
    const view = createView(match.state.map, 0, 0);
    (view as unknown as { entities: Map<number, typeof centre> }).entities = new Map([[centre.id, centre]]);
    mount(scene, view, { x: centre.x, y: centre.y });

    const visual = (scene as unknown as { entities: Map<number, { modelTop: number }> }).entities.get(centre.id)!;
    // A point high on the structure — its mast — well above the footprint and
    // above where the old fixed-height box stopped.
    expect(visual.modelTop).toBeGreaterThan(40);
    const high = scene.worldToScreen(centre.x, centre.y, visual.modelTop * 0.8);
    expect(scene.pickEntity(high.x, high.y, [centre])).toBe(centre.id);
    scene.dispose();
  });

  it("picks every pixel that genuinely hits the model, and nothing far beside it", async () => {
    const { scene } = await makeScene();
    const { createMatch } = await import("../../src/game/match");
    const { createSimContext } = await import("../../src/game/context");
    const { createNavGrid } = await import("../../src/game/pathfinding");
    const { spawnUnit } = await import("../../src/game/structures");
    const { createView } = await import("../../src/battle/viewState");
    const match = createMatch({ seed: 7, players: [{ name: "a", team: 0 }, { name: "b", team: 1 }] });
    const ctx = createSimContext(match.state, createNavGrid(match.state.map));
    const spawn = match.state.map.spawns[0];
    const tank = spawnUnit(ctx, 0, "tank", spawn.x + 400, spawn.y + 400);
    const view = createView(match.state.map, 0, 0);
    (view as unknown as { entities: Map<number, typeof tank> }).entities = new Map([[tank.id, tank]]);
    mount(scene, view, { x: tank.x, y: tank.y });
    const visual = (scene as unknown as { entities: Map<number, { group: THREE.Object3D }> }).entities.get(tank.id)!;
    visual.group.updateMatrixWorld(true);

    const three = await import("three");
    const camera = (scene as unknown as { camera: THREE.Camera }).camera;
    const bounds = scene.renderer.domElement.getBoundingClientRect();
    const rayAt = (x: number, y: number) => {
      const ray = new three.Raycaster();
      ray.setFromCamera(
        new three.Vector2((x / bounds.width) * 2 - 1, -(y / bounds.height) * 2 + 1),
        camera
      );
      return ray;
    };

    // Sweep a patch around the hull. Wherever the ray truly hits the meshes, the
    // click must select the tank — this is the "click shape matches what you
    // see" property, checked pixel by pixel rather than at one sample point.
    const centre = scene.worldToScreen(tank.x, tank.y, 8);
    let meshPixels = 0;
    let missed = 0;
    for (let dx = -48; dx <= 48; dx += 4) {
      for (let dy = -48; dy <= 48; dy += 4) {
        const x = centre.x + dx;
        const y = centre.y + dy;
        if (rayAt(x, y).intersectObject(visual.group, true).length === 0) continue;
        meshPixels += 1;
        if (scene.pickEntity(x, y, [tank]) !== tank.id) missed += 1;
      }
    }
    expect(meshPixels).toBeGreaterThan(20);
    expect(missed).toBe(0);

    // And a click well clear of the hull must not silently grab it.
    const outside = scene.worldToScreen(tank.x + 90, tank.y + 90, 8);
    expect(rayAt(outside.x, outside.y).intersectObject(visual.group, true)).toHaveLength(0);
    expect(scene.pickEntity(outside.x, outside.y, [tank])).toBeNull();
    scene.dispose();
  });

  it("prefers the nearer of two overlapping models", async () => {
    const { scene } = await makeScene();
    const { createMatch } = await import("../../src/game/match");
    const { createSimContext } = await import("../../src/game/context");
    const { createNavGrid } = await import("../../src/game/pathfinding");
    const { spawnUnit } = await import("../../src/game/structures");
    const { createView } = await import("../../src/battle/viewState");
    const match = createMatch({ seed: 7, players: [{ name: "a", team: 0 }, { name: "b", team: 1 }] });
    const ctx = createSimContext(match.state, createNavGrid(match.state.map));
    const spawn = match.state.map.spawns[0];
    // Two hulls close together; the click lands squarely on the nearer one.
    const front = spawnUnit(ctx, 0, "tank", spawn.x + 400, spawn.y + 400);
    const behind = spawnUnit(ctx, 0, "tank", spawn.x + 430, spawn.y + 470);
    const view = createView(match.state.map, 0, 0);
    (view as unknown as { entities: Map<number, typeof front> }).entities = new Map([
      [front.id, front],
      [behind.id, behind]
    ]);
    mount(scene, view, { x: front.x, y: front.y });
    const point = scene.worldToScreen(front.x, front.y, 8);
    expect(scene.pickEntity(point.x, point.y, [front, behind])).toBe(front.id);
    scene.dispose();
  });
});
