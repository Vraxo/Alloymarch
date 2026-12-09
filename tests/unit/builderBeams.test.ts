// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as THREE from "three";

/**
 * Regression cover for two complaints about the builder lasers:
 *  - they were orange, fat, and wandered around the shell;
 *  - they floated above the structure, painting light onto empty air.
 *
 * The fix has two halves, both asserted here: the beams are thin and pure
 * green, and every tip is resolved by a raycast against the target's actual
 * geometry, so a beam only ever exists when it can land on the model.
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
  return { scene, host, map };
}

type BeamMesh = THREE.InstancedMesh & { count: number };

function beamMeshes(scene: unknown): { build: BeamMesh; repair: BeamMesh } {
  const target = scene as Record<string, unknown>;
  return { build: target.buildBeams as BeamMesh, repair: target.builderRepairBeams as BeamMesh };
}

/** Colour a beam mesh was constructed with, as a hex number. */
function beamColor(mesh: BeamMesh): number {
  return (mesh.material as THREE.MeshBasicMaterial).color.getHex();
}

describe("builder lasers", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("is pure green and thin, not a warm construction ribbon", async () => {
    const { scene } = await makeScene();
    const { build, repair } = beamMeshes(scene);
    // Both the construction and the field-repair laser read as engineering
    // green, so colour alone tells the player who is doing the work.
    expect(beamColor(build)).toBe(0x00ff44);
    expect(beamColor(repair)).toBe(0x00ff44);
    for (const mesh of [build, repair]) {
      const material = mesh.material as THREE.MeshBasicMaterial;
      // Additive so overlapping lasers brighten instead of muddying.
      expect(material.blending).toBe(2);
      expect(material.depthWrite).toBe(false);
    }
    scene.dispose();
  });

  it("is thin enough to read as a laser, not a ribbon", async () => {
    const { BUILD_BEAM_RADIUS, REPAIR_BEAM_RADIUS } = await import("../../src/battle/render3d/battleScene");
    // A radius, in world units, against a camera that maps ~1.2 of them per
    // pixel. Under half a unit the line is sub-pixel and additive blending
    // makes it invisible; over two units it reads as a painted bar.
    for (const radius of [BUILD_BEAM_RADIUS, REPAIR_BEAM_RADIUS]) {
      expect(radius).toBeGreaterThanOrEqual(0.4);
      expect(radius).toBeLessThanOrEqual(2);
    }
    // Repair lasers are the thinner of the two.
    expect(REPAIR_BEAM_RADIUS).toBeLessThan(BUILD_BEAM_RADIUS);
  });

  it("draws a laser only when it can land on the model", async () => {
    const { scene } = await makeScene();
    const target = scene as unknown as {
      aimBeamAtModel: (
        visual: unknown,
        x: number,
        y: number,
        z: number,
        yaw: number,
        pitch: number,
        out: THREE.Vector3
      ) => boolean;
      beamTip: THREE.Vector3;
      entities: Map<number, unknown>;
      scene: THREE.Scene;
    };
    const { createMap } = await import("../../src/game/map");
    const { createBuildingModel } = await import("../../src/battle/render3d/models");

    const map = createMap(20261205, "dust-basin");
    const group = createBuildingModel("land-factory", { primary: 0x2b5a9a, glow: 0x5aa8ff, trim: 0x141c2a, name: "Cobalt" });
    group.position.set(20 * map.tileSize, 0, 20 * map.tileSize);
    group.updateMatrixWorld(true);
    const visual = { group, x: group.position.x, y: group.position.z };
    target.scene.add(group as unknown as THREE.Object3D);

    // Straight at the structure: the ray must hit and the tip sit on the hull,
    // not above it or beside it.
    const hit = target.aimBeamAtModel(visual, visual.x - 300, 30, visual.y, 0, 0, target.beamTip);
    expect(hit).toBe(true);
    // Inside the model's own footprint at a height it actually occupies.
    expect(Math.abs(target.beamTip.x - visual.x)).toBeLessThan(90);
    expect(Math.abs(target.beamTip.z - visual.y)).toBeLessThan(90);
    expect(target.beamTip.y).toBeGreaterThan(-5);
    expect(target.beamTip.y).toBeLessThan(120);

    // A target that is not where its model is — the case a stale radius used to
    // produce — must yield no beam at all rather than a laser into thin air.
    const away = target.aimBeamAtModel(
      { group, x: visual.x, y: visual.y + 6000 },
      visual.x - 300,
      30,
      visual.y,
      0,
      0,
      target.beamTip
    );
    expect(away).toBe(false);
    scene.dispose();
  });

  it("re-anchors the tip on the surface as the model grows", async () => {
    const { scene } = await makeScene();
    const target = scene as unknown as {
      aimBeamAtModel: (
        visual: unknown,
        x: number,
        y: number,
        z: number,
        yaw: number,
        pitch: number,
        out: THREE.Vector3
      ) => boolean;
      beamTip: THREE.Vector3;
      scene: THREE.Scene;
    };
    const { createMap } = await import("../../src/game/map");
    const { createBuildingModel } = await import("../../src/battle/render3d/models");
    const map = createMap(20261205, "dust-basin");
    const group = createBuildingModel("turret", { primary: 0x2b5a9a, glow: 0x5aa8ff, trim: 0x141c2a, name: "Cobalt" });
    group.position.set(16 * map.tileSize, 0, 16 * map.tileSize);
    group.updateMatrixWorld(true);
    const visual = { group, x: group.position.x, y: group.position.z };
    target.scene.add(group as unknown as THREE.Object3D);

    // The scene's own camera and layers must not filter the ray: keep the model
    // where the renderer would also put it.
    const tips: number[] = [];
    // Under construction the structure is squashed; the same must happen to
    // the beam tips, because they are read off the visible geometry.
    for (const scale of [0.3, 0.6, 1]) {
      group.scale.y = scale;
      group.updateMatrixWorld(true);
      const hit = target.aimBeamAtModel(visual, visual.x - 260, 30, visual.y, 0, 0, target.beamTip);
      expect(hit).toBe(true);
      tips.push(target.beamTip.y);
    }
    expect(tips[0]).toBeLessThan(tips[2]);
    scene.dispose();
  });
});
