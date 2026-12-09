// @vitest-environment jsdom
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { createTerrain, planGrassCells } from "../../src/battle/render3d/terrain";
import { createMap } from "../../src/game/map";
import { TERRAIN_GROUND, TERRAIN_ROCK } from "../../src/game/types";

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

  it("builds rock obstacles as single-cell boulders, one per rock tile", () => {
    const map = createMap(20261205, "dust-basin");
    const terrain = createTerrain(map);
    try {
      const rocks = terrain.group.getObjectByName("rock-field") as THREE.InstancedMesh;
      expect(rocks).toBeTruthy();
      const rockTiles = map.terrain.reduce((count: number, cell) => (cell === TERRAIN_ROCK ? count + 1 : count), 0);
      expect(rockTiles).toBeGreaterThan(0);
      // Exactly one boulder per rock cell: the old two-per-tile clusters spanned
      // several tiles and read as a rock pile instead of a terrain obstacle.
      expect(rocks.count).toBe(rockTiles);

      const matrix = new THREE.Matrix4();
      const position = new THREE.Vector3();
      const quaternion = new THREE.Quaternion();
      const scale = new THREE.Vector3();
      const cells = new Set<string>();
      for (let instance = 0; instance < rocks.count; instance += 1) {
        rocks.getMatrixAt(instance, matrix);
        matrix.decompose(position, quaternion, scale);
        // Seated on its own cell, never straddling the boundary.
        const cellX = Math.floor(position.x / map.tileSize);
        const cellZ = Math.floor(position.z / map.tileSize);
        expect(map.terrain[cellZ * map.width + cellX]).toBe(TERRAIN_ROCK);
        cells.add(`${cellX},${cellZ}`);
        // Footprint stays inside the cell, so neighbours never merge visually.
        expect(scale.x * 2).toBeLessThanOrEqual(map.tileSize);
        expect(scale.z * 2).toBeLessThanOrEqual(map.tileSize);
        // Yaw only: a tilted boulder breaks the grid silhouette. Turning the
        // boulder upside down is still "no tilt", so compare the up axis.
        const up = new THREE.Vector3(0, 1, 0).applyQuaternion(quaternion);
        expect(Math.abs(up.y)).toBeCloseTo(1, 6);
      }
      // No two boulders share a cell.
      expect(cells.size).toBe(rockTiles);
    } finally {
      terrain.dispose();
    }
  });

  it("dresses the cleared apron around every extraction pool with grass", () => {
    const map = createMap(20261205, "dust-basin");
    const plan = planGrassCells(map);
    expect(map.pools.length).toBeGreaterThan(0);
    // Every pool is framed by a ring of dressed ground, not a bald patch.
    for (const pool of map.pools) {
      const ring = plan.lawn.filter(
        (cell) => Math.hypot(cell.x - pool.x, cell.y - pool.y) < 2.5 && Math.hypot(cell.x - pool.x, cell.y - pool.y) > 0.9
      );
      expect(ring.length).toBeGreaterThan(0);
    }
    expect(plan.lawn.length).toBeGreaterThan(0);
    // The tall verge exists and never grows on a pit or a rock.
    expect(plan.fringe.length).toBeGreaterThan(0);
    for (const cell of plan.fringe) {
      expect(map.terrain[cell.y * map.width + cell.x]).toBe(TERRAIN_GROUND);
      const nearest = Math.min(...map.pools.map((pool) => Math.hypot(pool.x - cell.x, pool.y - cell.y)));
      expect(nearest).toBeGreaterThan(1.0);
      expect(nearest).toBeLessThan(2.2);
    }
    // Nothing bare is ever planned: pools, rock and water stay clear.
    for (const cell of [...plan.lawn, ...plan.fringe]) {
      expect(map.terrain[cell.y * map.width + cell.x]).toBe(TERRAIN_GROUND);
    }
    expect(plan.lawn.length).toBeLessThan(map.width * map.height);
  });

  it("returns the same plan on every call, so terrain rebuilds are stable", () => {
    const map = createMap(20261205, "dust-basin");
    expect(planGrassCells(map)).toEqual(planGrassCells(map));
  });
});
