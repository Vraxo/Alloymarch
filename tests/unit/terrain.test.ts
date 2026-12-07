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
      // The hole is an alpha-tested cutout, so the ground stays one opaque
      // mesh and does not depend on the grid/vertex resolution.
      const fullTriangles = geometry.parameters.widthSegments * geometry.parameters.heightSegments * 6;
      expect(index!.count).toBe(fullTriangles);

      const pits = terrain.group.getObjectByName("resource-pits") as THREE.Group;
      expect(pits).toBeTruthy();
      expect(pits.children).toHaveLength(map.pools.length);
      const bounds = new THREE.Box3().setFromObject(pits);
      expect(bounds.min.y).toBeLessThan(-6);
      const size = new THREE.Vector3();
      // Five six-corner rings plus the floor centre: a stepped hex pit.
      const pitGeometry = (pits.children[0] as THREE.Mesh).geometry as THREE.BufferGeometry;
      expect(pitGeometry.getAttribute("position").count).toBe(31);
      const radius = map.tileSize * 0.475;
      for (const child of pits.children) {
        const material = (child as THREE.Mesh).material as THREE.MeshStandardMaterial;
        expect(material.vertexColors).toBe(true);
        expect(material.emissive.getHex()).toBe(0);
        // A pit must not spill into neighbouring cells.
        new THREE.Box3().setFromObject(child).getSize(size);
        expect(size.x).toBeLessThanOrEqual(map.tileSize);
        expect(size.z).toBeLessThanOrEqual(map.tileSize);

        // The lip is a perfect hexagon: every outer vertex sits exactly on
        // the same radius, with no seeded wobble.
        const geometry = (child as THREE.Mesh).geometry as THREE.BufferGeometry;
        const positions = geometry.getAttribute("position");
        for (let index = 0; index < 6; index += 1) {
          const x = positions.getX(index);
          const z = positions.getZ(index);
          expect(Math.hypot(x, z)).toBeCloseTo(radius, 5);
        }
      }

      // Pools read as clean hexagons: no spoil rocks ring the lip.
      expect(terrain.group.getObjectByName("resource-spoil")).toBeUndefined();
    } finally {
      terrain.dispose();
    }
  });
});
