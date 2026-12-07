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
      for (const child of pits.children) {
        const material = (child as THREE.Mesh).material as THREE.MeshStandardMaterial;
        expect(material.vertexColors).toBe(true);
        expect(material.emissive.getHex()).toBe(0);
        // A pit must not spill into neighbouring cells.
        new THREE.Box3().setFromObject(child).getSize(size);
        expect(size.x).toBeLessThanOrEqual(map.tileSize);
        expect(size.z).toBeLessThanOrEqual(map.tileSize);
      }

      // Spoil stones are also cell-bound, not just the pit mesh.
      const spoil = terrain.group.getObjectByName("resource-spoil") as THREE.InstancedMesh;
      expect(spoil).toBeTruthy();
      expect(spoil.count).toBe(map.pools.length * 7);
      const matrix = new THREE.Matrix4();
      const position = new THREE.Vector3();
      const rotation = new THREE.Quaternion();
      const scale = new THREE.Vector3();
      for (let index = 0; index < spoil.count; index += 1) {
        spoil.getMatrixAt(index, matrix);
        matrix.decompose(position, rotation, scale);
        const pool = map.pools.reduce((nearest, candidate) => {
          const cx = (candidate.x + 0.5) * map.tileSize;
          const cz = (candidate.y + 0.5) * map.tileSize;
          const nearestX = (nearest.x + 0.5) * map.tileSize;
          const nearestZ = (nearest.y + 0.5) * map.tileSize;
          return Math.hypot(position.x - cx, position.z - cz) < Math.hypot(position.x - nearestX, position.z - nearestZ)
            ? candidate
            : nearest;
        }, map.pools[0]);
        const half = map.tileSize / 2;
        expect(Math.abs(position.x - (pool.x + 0.5) * map.tileSize) + scale.x * 1.15).toBeLessThanOrEqual(half + 0.01);
        expect(Math.abs(position.z - (pool.y + 0.5) * map.tileSize) + scale.z * 1.15).toBeLessThanOrEqual(half + 0.01);
      }
    } finally {
      terrain.dispose();
    }
  });
});
