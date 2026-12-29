import { describe, expect, it } from "vitest";
import * as THREE from "three";
import {
  applyBuildingLevelVisuals,
  cloneModelMaterials,
  createBuildingModel,
  createUnitModel,
  TEAM_PALETTES
} from "../../src/battle/render3d/models";
import { buildingDefinition } from "../../src/content/buildings";

function barrelState(group: THREE.Group): { single: boolean; twin: number } {
  let single = false;
  let twin = 0;
  group.traverse((child) => {
    if (child.name === "barrel-single") single = child.visible;
    if (child.name === "barrel-multi" && child.visible) twin += 1;
  });
  return { single, twin };
}

function countVisible(group: THREE.Group, name: string): number {
  let count = 0;
  group.traverse((child) => {
    if (child.name === name && child.visible) count += 1;
  });
  return count;
}

describe("turret silhouette", () => {
  it("starts with a single barrel", () => {
    const turret = createBuildingModel("turret", TEAM_PALETTES[0]);
    expect(barrelState(turret)).toEqual({ single: true, twin: 0 });
  });

  it("fits a twin cannon when upgraded", () => {
    const turret = createBuildingModel("turret", TEAM_PALETTES[1]);
    applyBuildingLevelVisuals(turret, 2);
    expect(barrelState(turret)).toEqual({ single: false, twin: 2 });
    applyBuildingLevelVisuals(turret, 1);
    expect(barrelState(turret)).toEqual({ single: true, twin: 0 });
  });

  it("adds the third tube on Gun 3 and swaps mounts for Artillery and Fire", () => {
    const turret = createBuildingModel("turret", TEAM_PALETTES[0]);

    applyBuildingLevelVisuals(turret, 3);
    expect(countVisible(turret, "barrel-centre")).toBe(1);
    expect(barrelState(turret)).toEqual({ single: false, twin: 2 });

    applyBuildingLevelVisuals(turret, 4);
    expect(countVisible(turret, "barrel-arty")).toBe(1);
    expect(barrelState(turret)).toEqual({ single: false, twin: 0 });
    expect(countVisible(turret, "barrel-centre")).toBe(0);

    applyBuildingLevelVisuals(turret, 5);
    expect(countVisible(turret, "barrel-flame")).toBe(1);
    expect(countVisible(turret, "barrel-arty")).toBe(0);
  });

  it("leaves structures without barrel parts untouched", () => {
    const extractor = createBuildingModel("extractor", TEAM_PALETTES[0]);
    applyBuildingLevelVisuals(extractor, 2);
    expect(barrelState(extractor)).toEqual({ single: false, twin: 0 });
  });

  it("keeps the one-cell extractor silhouette inside its tile", () => {
    const extractor = createBuildingModel("extractor", TEAM_PALETTES[0]);
    expect(extractor.getObjectByName("shadow")).toBeUndefined();
    const box = new THREE.Box3().setFromObject(extractor);
    const size = new THREE.Vector3();
    box.getSize(size);
    expect(size.x).toBeLessThanOrEqual(64);
    expect(size.z).toBeLessThanOrEqual(64);
  });
});

describe("faction palettes and structure materials", () => {
  it("gives the local team green and the enemy red", () => {
    const own = TEAM_PALETTES[0];
    const enemy = TEAM_PALETTES[1];
    // Green: the green channel dominates by a wide margin.
    const ownRgb = new THREE.Color(own.primary);
    expect(ownRgb.g).toBeGreaterThan(ownRgb.r * 1.8);
    expect(ownRgb.g).toBeGreaterThan(ownRgb.b * 1.8);
    // Red: red dominates the enemy paint just as clearly.
    const enemyRgb = new THREE.Color(enemy.primary);
    expect(enemyRgb.r).toBeGreaterThan(enemyRgb.g * 2.2);
    expect(enemyRgb.r).toBeGreaterThan(enemyRgb.b * 2.2);
  });

  it("keeps enemy structures mostly concrete grey instead of solid red", () => {
    for (const kind of ["command-center", "land-factory", "air-factory", "turret"] as const) {
      const model = createBuildingModel(kind, TEAM_PALETTES[1]);
      let teamArea = 0;
      let totalArea = 0;
      model.traverse((child) => {
        if (!(child instanceof THREE.Mesh)) return;
        const material = child.material;
        if (!(material instanceof THREE.MeshStandardMaterial)) return;
        const color = material.color.clone().convertLinearToSRGB();
        child.geometry.computeBoundingBox();
        const size = child.geometry.boundingBox!.getSize(new THREE.Vector3());
        const area = Math.max(1, size.x * size.z);
        totalArea += area;
        // Team paint is the only strongly saturated red left on the model.
        if (color.r > 0.4 && color.r > color.g * 1.9 && color.r > color.b * 1.9) teamArea += area;
      });
      expect(totalArea).toBeGreaterThan(0);
      expect(teamArea / totalArea).toBeLessThan(0.2);
    }
  });
});

describe("factory footprints", () => {
  it("uses narrow 1x2 pads for the troop factories", () => {
    const land = buildingDefinition("land-factory").footprint;
    const air = buildingDefinition("air-factory").footprint;
    const landCells = land.w * land.h;
    const airCells = air.w * air.h;
    expect(landCells).toBe(2);
    expect(airCells).toBe(2);
    expect(Math.min(land.w, land.h)).toBe(1);
    expect(Math.min(air.w, air.h)).toBe(1);
  });

  it("fits the factory models inside their pads", () => {
    const tile = 64;
    for (const kind of ["land-factory", "air-factory"] as const) {
      const def = buildingDefinition(kind);
      const model = createBuildingModel(kind, TEAM_PALETTES[0]);
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      expect(size.x).toBeLessThanOrEqual(def.footprint.w * tile);
      expect(size.z).toBeLessThanOrEqual(def.footprint.h * tile);
    }
  });
});

/**
 * Material ownership.
 *
 * The renderer releases an entity visual when the entity dies, leaves vision or the
 * match ends. What it may dispose there is only what that visual was given its own
 * copy of — the shared cache is what keeps a hundred tanks in one shader, and
 * disposing a cache entry on a kill forces every other live hull of that type to
 * rebuild it. That used to happen, because the scene collected "all standard
 * materials on this model" as the set it owned.
 */
describe("material ownership", () => {
  function meshMaterials(group: THREE.Object3D): THREE.Material[] {
    const found: THREE.Material[] = [];
    group.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      const material = child.material;
      if (Array.isArray(material)) found.push(...material);
      else if (material) found.push(material);
    });
    return found;
  }

  it("hands every unit of a kind the same material objects", () => {
    const first = createUnitModel("tank", TEAM_PALETTES[0]);
    const second = createUnitModel("tank", TEAM_PALETTES[0]);
    const shared = meshMaterials(first).filter((material) => meshMaterials(second).includes(material));
    expect(shared.length).toBeGreaterThan(0);
  });

  it("returns exactly the materials a cloned model owns", () => {
    const model = createUnitModel("tank", TEAM_PALETTES[0]);
    const before = meshMaterials(model);
    const owned = cloneModelMaterials(model);
    expect(owned.length).toBeGreaterThan(0);
    // Every material now on the model is one the caller was handed, and none of the
    // originals it replaced are still reachable from it.
    for (const material of meshMaterials(model)) expect(owned).toContain(material);
    for (const material of before) expect(owned).not.toContain(material);
  });

  it("leaves the shared cache usable when a model releases only its own", () => {
    const first = createUnitModel("tank", TEAM_PALETTES[0]);
    const cached = meshMaterials(first)[0];
    let cacheDisposed = false;
    cached.addEventListener("dispose", () => {
      cacheDisposed = true;
    });

    const mine = createUnitModel("tank", TEAM_PALETTES[0]);
    for (const material of cloneModelMaterials(mine)) material.dispose();
    expect(cacheDisposed).toBe(false);

    // The stronger check: the cache still hands out that same material object, so a
    // unit built after the release is unaffected by it.
    const later = createUnitModel("tank", TEAM_PALETTES[0]);
    expect(meshMaterials(later)).toContain(cached);
  });

  it("gives two meshes that shared a material the same clone", () => {
    const model = createBuildingModel("fabricator", TEAM_PALETTES[1]);
    // A factory model does reuse materials across meshes — otherwise the whole
    // cache, and this test, would be pointless.
    const sources = new Set(meshMaterials(model));
    expect(
      meshMaterials(model).length,
      "a model should reference more meshes than distinct materials"
    ).toBeGreaterThan(sources.size);

    const owned = cloneModelMaterials(model);
    // One clone per distinct source, and no source left behind: if this ever
    // returns one entry per mesh, a model fragments into parts that no longer
    // share a shader program, and the returned set stops being what to dispose.
    expect(owned.length).toBe(sources.size);
    expect(new Set(owned).size).toBe(owned.length);
    for (const material of meshMaterials(model)) expect(owned).toContain(material);
  });
});
