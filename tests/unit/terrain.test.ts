import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { createTerrain } from "../../src/battle/render3d/terrain";
import { createMap } from "../../src/game/map";

describe("battlefield terrain", () => {
  it("places the ground and apron on the zero-based map footprint", () => {
    const map = createMap(20261205, "dust-basin");
    const width = map.width * map.tileSize;
    const height = map.height * map.tileSize;
    const terrain = createTerrain(map);
    try {
      const ground = terrain.group.children[0] as THREE.Mesh;
      const apron = terrain.group.children[1] as THREE.Mesh;
      const geometry = ground.geometry as THREE.PlaneGeometry;
      geometry.computeBoundingBox();
      const box = geometry.boundingBox!;

      expect(ground.position.x).toBeCloseTo(width / 2);
      expect(ground.position.z).toBeCloseTo(height / 2);
      // Rocks, pools, fog and units all use 0..width coordinates, so the
      // ground must span exactly the same square after its offset.
      expect(box.min.x + ground.position.x).toBeCloseTo(0);
      expect(box.max.x + ground.position.x).toBeCloseTo(width);
      expect(box.min.z + ground.position.z).toBeCloseTo(0);
      expect(box.max.z + ground.position.z).toBeCloseTo(height);
      expect(apron.position.x).toBeCloseTo(width / 2);
      expect(apron.position.z).toBeCloseTo(height / 2);
      expect(() => terrain.update(0.016)).not.toThrow();
    } finally {
      terrain.dispose();
    }
  });

  it("renders resource pools as dark, unlit ground dents", () => {
    const map = createMap(20261205, "dust-basin");
    const terrain = createTerrain(map);
    try {
      const dents = terrain.group.getObjectByName("resource-dents") as THREE.Group;
      expect(dents).toBeTruthy();
      expect(dents.children).toHaveLength(map.pools.length);
      for (const child of dents.children) {
        const material = (child as THREE.Mesh).material as THREE.MeshStandardMaterial;
        expect(material.emissive.getHex()).toBe(0);
        expect(material.transparent).toBe(false);
        expect(material.color.getHex()).toBeLessThan(0x222222);
      }
    } finally {
      terrain.dispose();
    }
  });
});
