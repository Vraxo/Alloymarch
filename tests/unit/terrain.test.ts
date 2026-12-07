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

  it("carves resource pools directly into the ground instead of stacking a decal", () => {
    const map = createMap(20261205, "dust-basin");
    const terrain = createTerrain(map);
    try {
      const ground = terrain.group.children[0] as THREE.Mesh;
      const geometry = ground.geometry as THREE.PlaneGeometry;
      const position = geometry.getAttribute("position");
      const color = geometry.getAttribute("color");
      const width = map.width * map.tileSize;
      const height = map.height * map.tileSize;
      const pool = map.pools[0];
      const centerX = (pool.x + 0.5) * map.tileSize;
      const centerZ = (pool.y + 0.5) * map.tileSize;
      let nearest = -1;
      let nearestDistance = Infinity;
      for (let index = 0; index < position.count; index += 1) {
        const distance = Math.hypot(
          position.getX(index) + width / 2 - centerX,
          position.getZ(index) + height / 2 - centerZ
        );
        if (distance < nearestDistance) {
          nearestDistance = distance;
          nearest = index;
        }
      }
      expect(nearest).toBeGreaterThanOrEqual(0);
      expect(nearestDistance).toBeLessThan(1);
      expect(position.getY(nearest)).toBeLessThan(-8);
      expect(color.getX(nearest)).toBeLessThan(0.2);
      expect(color.getY(nearest)).toBeLessThan(0.2);
      expect(color.getZ(nearest)).toBeLessThan(0.2);
      expect(terrain.group.getObjectByName("resource-dents")).toBeUndefined();
    } finally {
      terrain.dispose();
    }
  });
});
