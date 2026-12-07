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

  it("cuts real pits into the ground and fills them with recessed geometry", () => {
    const map = createMap(20261205, "dust-basin");
    const terrain = createTerrain(map);
    try {
      const ground = terrain.group.children[0] as THREE.Mesh;
      const geometry = ground.geometry as THREE.PlaneGeometry;
      const index = geometry.getIndex();
      expect(index).toBeTruthy();
      const fullTriangles = geometry.parameters.widthSegments * geometry.parameters.heightSegments * 6;
      expect(index!.count).toBeLessThan(fullTriangles);

      const pits = terrain.group.getObjectByName("resource-pits") as THREE.Group;
      expect(pits).toBeTruthy();
      expect(pits.children).toHaveLength(map.pools.length);
      const bounds = new THREE.Box3().setFromObject(pits);
      expect(bounds.min.y).toBeLessThan(-6);
      for (const child of pits.children) {
        const material = (child as THREE.Mesh).material as THREE.MeshStandardMaterial;
        expect(material.vertexColors).toBe(true);
        expect(material.emissive.getHex()).toBe(0);
      }
    } finally {
      terrain.dispose();
    }
  });
});
