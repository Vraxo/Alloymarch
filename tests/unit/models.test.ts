import { describe, expect, it } from "vitest";
import * as THREE from "three";
import {
  applyBuildingLevelVisuals,
  createBuildingModel,
  TEAM_PALETTES
} from "../../src/battle/render3d/models";

function barrelState(group: THREE.Group): { single: boolean; twin: number } {
  let single = false;
  let twin = 0;
  group.traverse((child) => {
    if (child.name === "barrel-single") single = child.visible;
    if (child.name === "barrel-multi" && child.visible) twin += 1;
  });
  return { single, twin };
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

  it("leaves structures without barrel parts untouched", () => {
    const extractor = createBuildingModel("extractor", TEAM_PALETTES[0]);
    applyBuildingLevelVisuals(extractor, 2);
    expect(barrelState(extractor)).toEqual({ single: false, twin: 0 });
  });

  it("keeps the one-cell extractor silhouette inside its tile", () => {
    const extractor = createBuildingModel("extractor", TEAM_PALETTES[0]);
    const shadow = extractor.getObjectByName("shadow");
    if (shadow?.parent) shadow.parent.remove(shadow);
    const box = new THREE.Box3().setFromObject(extractor);
    const size = new THREE.Vector3();
    box.getSize(size);
    expect(size.x).toBeLessThanOrEqual(64);
    expect(size.z).toBeLessThanOrEqual(64);
  });
});
