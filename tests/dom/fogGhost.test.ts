// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as THREE from "three";
import type { BuildingState, UnitState } from "../../src/game/types";
import type { MatchView } from "../../src/battle/viewState";
import type { BattleScene } from "../../src/battle/render3d/battleScene";

/**
 * Last-known structures after the fog closes over them.
 *
 * Two complaints from a player, both about the same moment: a structure scouted
 * once and then covered by fog kept *moving* (an idle turret went on sweeping
 * its gun) and turned into a flat pale silhouette — one unlit `MeshBasicMaterial`
 * at `#8899aa` and 34% opacity over every mesh, which over grass reads as white.
 * A ghost is a memory; it may not look brighter or busier than the live thing it
 * remembers.
 *
 * The renderer keeps ghosts for enemy *structures* only. An enemy unit that
 * leaves vision is simply gone, and that is pinned here too so it stays a
 * decision rather than an accident.
 */

const FakeRenderer = class {
  domElement: HTMLCanvasElement;
  shadowMap = { enabled: false, type: 0 };
  toneMapping = 0;
  toneMappingExposure = 1;
  constructor() {
    this.domElement = document.createElement("canvas");
  }
  setPixelRatio(): void {
    /* fixed */
  }
  setSize(): void {
    /* fixed */
  }
  render(): void {
    /* fixed */
  }
  dispose(): void {
    /* fixed */
  }
  forceContextLoss(): void {
    /* fixed */
  }
  setAnimationLoop(): void {
    /* fixed */
  }
  info = { render: { calls: 0 }, memory: { geometries: 0, textures: 0 } };
  capabilities = { isWebGL2: true, getMaxAnisotropy: () => 1 };
  getContext(): unknown {
    return {};
  }
};

vi.mock("three", async () => {
  const actual = await vi.importActual<typeof import("three")>("three");
  return { ...actual, WebGLRenderer: FakeRenderer };
});

class FakeObserver {
  observe(): void {
    /* fixed */
  }
  disconnect(): void {
    /* fixed */
  }
  unobserve(): void {
    /* fixed */
  }
}

type Visual = {
  group: THREE.Group;
  ghost: boolean;
  turret: THREE.Object3D | null;
  scanBlend: number;
};

type Internals = {
  entities: Map<number, Visual>;
};

interface Harness {
  scene: BattleScene;
  view: MatchView;
  /** The remembered structure this harness planted, and the unit beside it. */
  turret: BuildingState;
  enemyUnit: UnitState;
  visuals: () => Map<number, Visual>;
  fog: () => void;
  rescout: (id: number) => void;
}

/** A battle with everything scouted: one visible turret the player can then lose. */
async function setup(): Promise<Harness> {
  vi.stubGlobal("ResizeObserver", FakeObserver);
  const host = document.createElement("div");
  document.body.appendChild(host);
  Object.defineProperty(host, "clientWidth", { value: 800, configurable: true });
  Object.defineProperty(host, "clientHeight", { value: 600, configurable: true });

  const { BattleScene } = await import("../../src/battle/render3d/battleScene");
  const { createMatch } = await import("../../src/game/match");
  const { createView, applySnapshot } = await import("../../src/battle/viewState");
  const { createSnapshot } = await import("../../src/game/snapshot");

  const match = createMatch({ seed: 7, players: [{ name: "a", team: 0 }, { name: "b", team: 1 }] });
  const scene = new BattleScene(host, match.state.map, 0, "low");
  const view = createView(match.state.map, 0, 0);

  // Scouted: an unfiltered snapshot plus full vision puts the enemy base, and a
  // turret standing beside it, into the view.
  applySnapshot(view, createSnapshot(match.state, null, []));
  view.visible.fill(2);
  const base = [...view.entities.values()].find(
    (entity): entity is BuildingState => entity.team === 1 && entity.category === "building"
  )!;
  // A defence turret on the enemy side, idle, so its gun sweeps while it is
  // live. `cooldown` starts at zero because that is what "nothing to shoot" is.
  const turret: BuildingState = { ...base, id: 7777, kind: "turret", level: 1, built: true, cooldown: 0 };
  view.entities.set(turret.id, turret);
  const ownUnit = [...view.entities.values()].find((entity): entity is UnitState => entity.category === "unit")!;
  const enemyUnit: UnitState = { ...ownUnit, id: 8888, team: 1 };

  const internals = scene as unknown as Internals;
  const sync = (dt = 1 / 60): void => scene.sync(view, dt);
  sync();

  return {
    scene,
    view,
    turret,
    enemyUnit,
    visuals: () => internals.entities,
    /** The fog closes: a filtered snapshot no longer carries the turret. */
    fog: () => {
      applySnapshot(view, createSnapshot(match.state, 0, []));
      sync();
    },
    rescout: (id: number) => {
      view.visible.fill(2);
      view.entities.set(id, turret);
      view.knownBuildings.delete(id);
      sync();
    }
  };
}

interface Swatch {
  type: string;
  luminance: number;
  opacity: number;
  transparent: boolean;
}

/** Every distinct material a model is drawing with, as colour + brightness. */
function swatches(visual: Visual): Swatch[] {
  const seen = new Map<string, Swatch>();
  visual.group.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh) return;
    const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of list) {
      const lit = material as THREE.MeshStandardMaterial;
      const colour = lit.color?.getHex() ?? 0;
      const key = `${material.type}:${colour.toString(16)}:${material.opacity}`;
      seen.set(key, {
        type: material.type,
        luminance: ((colour >> 16) & 0xff) / 255 + (((colour >> 8) & 0xff) / 255) * 2 + (colour & 0xff) / 255,
        opacity: material.opacity,
        transparent: material.transparent
      });
    }
  });
  return [...seen.values()];
}

function averageLuminance(list: Swatch[]): number {
  return list.reduce((total, entry) => total + entry.luminance, 0) / Math.max(1, list.length);
}

describe("a structure the fog closes over", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("stays on the field as a memory of where it was", async () => {
    const harness = await setup();
    harness.fog();

    const ghost = harness.visuals().get(7777);
    expect(ghost).toBeDefined();
    expect(ghost!.ghost).toBe(true);

    harness.scene.dispose();
  });

  it("keeps its own colours instead of turning into a pale silhouette", async () => {
    const harness = await setup();
    const live = averageLuminance(swatches(harness.visuals().get(7777)!));
    harness.fog();
    const remembered = swatches(harness.visuals().get(7777)!);

    // The old ghost was `#8899aa` at 34% opacity on every mesh: unlit, and
    // lighter than the structure it remembered.
    for (const swatch of remembered) {
      expect(swatch.type).not.toBe("MeshBasicMaterial");
    }
    expect(averageLuminance(remembered)).toBeLessThan(live);

    // Still a ghost, though: dimmed and slightly see-through, not a live twin.
    for (const swatch of remembered) {
      expect(swatch.transparent).toBe(true);
      expect(swatch.opacity).toBeLessThan(1);
      expect(swatch.opacity).toBeGreaterThan(0.5);
    }

    harness.scene.dispose();
  });

  it("stops its idle turret sweep while it is only a memory", async () => {
    const harness = await setup();
    const turret = harness.visuals().get(7777)!.turret!;
    const live = turret.rotation.y;
    for (let frame = 0; frame < 120; frame += 1) harness.scene.sync(harness.view, 1 / 60);
    // The sweep is what makes a defence read as alive; it has to be running
    // before fogging, or the assertion below proves nothing.
    expect(Math.abs(turret.rotation.y - live)).toBeGreaterThan(0.01);

    harness.fog();
    const frozen = turret.rotation.y;
    for (let frame = 0; frame < 180; frame += 1) harness.scene.sync(harness.view, 1 / 60);
    expect(turret.rotation.y).toBe(frozen);
    expect(harness.visuals().get(7777)!.scanBlend).toBeGreaterThan(0);

    harness.scene.dispose();
  });

  it("comes back to life, in full colour, when it is scouted again", async () => {
    const harness = await setup();
    const before = swatches(harness.visuals().get(7777)!);
    harness.fog();
    harness.rescout(7777);

    const visual = harness.visuals().get(7777)!;
    expect(visual.ghost).toBe(false);
    expect(swatches(visual)).toEqual(before);

    const turret = visual.turret!;
    const resumed = turret.rotation.y;
    for (let frame = 0; frame < 180; frame += 1) harness.scene.sync(harness.view, 1 / 60);
    expect(Math.abs(turret.rotation.y - resumed)).toBeGreaterThan(0.01);

    harness.scene.dispose();
  });

  it("leaves nothing behind for an enemy unit that leaves vision", async () => {
    const harness = await setup();
    const { id } = harness.enemyUnit;
    harness.view.entities.set(id, harness.enemyUnit);
    harness.view.visible.fill(2);
    harness.scene.sync(harness.view, 1 / 60);
    expect(harness.visuals().has(id)).toBe(true);

    // No memory of units: the fog takes the whole thing, position and all.
    harness.view.visible.fill(0);
    harness.view.entities.delete(id);
    harness.scene.sync(harness.view, 1 / 60);
    expect(harness.visuals().has(id)).toBe(false);

    harness.scene.dispose();
  });
});
