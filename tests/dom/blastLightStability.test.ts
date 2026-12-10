// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as THREE from "three";
import type { Effect } from "../../src/game/types";

/**
 * Regression cover for "my scout and an enemy scout destroyed each other. in
 * that moment, the game froze for about 1 second."
 *
 * An explosion used to carry its own `PointLight` inside the effect group.
 * three.js folds the number of each light type into every lit material's
 * shader, so the first blast of a match (two recon units meeting) recompiled
 * the terrain, every hull and every structure — a second of frozen frames on a
 * phone — and the blast fading out recompiled them all again.
 *
 * The scene now owns a fixed pool of blast lights, added once at construction.
 * What these tests pin down is the *observable* consequence: the set of light
 * objects in the scene is the same before, during and after an explosion, and
 * the blast still lights the ground (otherwise the pool would simply be dark).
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

type SceneInternals = {
  syncEffects: (view: { effects: Effect[] }, dt: number) => void;
};

async function makeScene() {
  vi.stubGlobal("ResizeObserver", FakeObserver);
  const host = document.createElement("div");
  document.body.appendChild(host);
  Object.defineProperty(host, "clientWidth", { value: 800, configurable: true });
  Object.defineProperty(host, "clientHeight", { value: 600, configurable: true });
  const { BattleScene } = await import("../../src/battle/render3d/battleScene");
  const { createMap } = await import("../../src/game/map");
  const map = createMap(20261205, "dust-basin");
  const scene = new BattleScene(host, map, 0, "low");
  return { scene };
}

/** Every light the renderer would count, in scene order. */
function lightsIn(scene: THREE.Object3D): THREE.Light[] {
  const lights: THREE.Light[] = [];
  scene.traverse((object) => {
    if ((object as THREE.Light).isLight) lights.push(object as THREE.Light);
  });
  return lights;
}

function explosion(id = 1): Effect {
  return { id, kind: "explosion", x: 420, y: 260, z: 0, radius: 28, ttl: 0.85, team: 1 };
}

describe("blast lighting", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("keeps the same lights in the scene for the whole life of a blast", async () => {
    const { scene } = await makeScene();
    const internals = scene as unknown as SceneInternals;

    const before = lightsIn(scene.scene);
    expect(before.length).toBeGreaterThan(0);

    internals.syncEffects({ effects: [explosion()] }, 1 / 60);
    const during = lightsIn(scene.scene);
    expect(during).toHaveLength(before.length);
    // Same objects, not merely the same number: a replaced light would still
    // recompile every material.
    expect(new Set(during)).toEqual(new Set(before));

    // Step past the blast's ttl so the effect is torn down.
    internals.syncEffects({ effects: [] }, 1);
    const after = lightsIn(scene.scene);
    expect(new Set(after)).toEqual(new Set(before));
    expect(after).toHaveLength(before.length);

    scene.dispose();
  });

  it("lights the ground during a blast and is dark again afterwards", async () => {
    const { scene } = await makeScene();
    const internals = scene as unknown as SceneInternals;
    // The pool starts dark: the ambient rig is always on, so only the blast
    // lights are allowed to move.
    const dark = lightsIn(scene.scene).filter((light) => (light as THREE.PointLight).isPointLight);
    expect(dark.every((light) => light.intensity === 0)).toBe(true);

    internals.syncEffects({ effects: [explosion()] }, 1 / 60);
    const lit = lightsIn(scene.scene).filter(
      (light) => (light as THREE.PointLight).isPointLight && light.intensity > 0
    );
    expect(lit).toHaveLength(1);
    // The flash sits over the wreck, not at the scene origin.
    expect(lit[0].position.x).toBeCloseTo(420);
    expect(lit[0].position.z).toBeCloseTo(260);

    internals.syncEffects({ effects: [] }, 1);
    const after = lightsIn(scene.scene).filter((light) => (light as THREE.PointLight).isPointLight);
    expect(after.every((light) => light.intensity === 0)).toBe(true);

    scene.dispose();
  });

  it("shares a fixed pool between simultaneous blasts", async () => {
    const { scene } = await makeScene();
    const internals = scene as unknown as SceneInternals;
    const before = lightsIn(scene.scene);

    // Two scouts trading kills in the same tick produce two blasts at once.
    internals.syncEffects({ effects: [explosion(1), { ...explosion(2), x: 600, y: 300 }] }, 1 / 60);
    expect(lightsIn(scene.scene)).toHaveLength(before.length);
    const lit = lightsIn(scene.scene).filter(
      (light) => (light as THREE.PointLight).isPointLight && light.intensity > 0
    );
    expect(lit).toHaveLength(2);

    internals.syncEffects({ effects: [] }, 1);
    expect(lightsIn(scene.scene)).toHaveLength(before.length);

    scene.dispose();
  });
});
