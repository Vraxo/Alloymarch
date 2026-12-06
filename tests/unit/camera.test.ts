import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { createBattleCamera, placeBattleCamera } from "../../src/battle/render3d/camera";

describe("battlefield camera", () => {
  it.each([16 / 9, 4 / 3, 21 / 9, 1])("projects square ground tiles as squares at aspect %f", (aspect) => {
    const width = 1600;
    const height = width / aspect;
    const camera = createBattleCamera(1080, aspect);
    placeBattleCamera(camera, { x: 500, y: 500 }, 1080, 1);
    camera.updateMatrixWorld(true);

    const project = (x: number, z: number): THREE.Vector2 => {
      const point = new THREE.Vector3(x, 0, z).project(camera);
      return new THREE.Vector2((point.x + 1) / 2 * width, (-point.y + 1) / 2 * height);
    };

    const origin = project(500, 500);
    const alongX = project(564, 500);
    const alongZ = project(500, 564);

    expect(Math.abs(alongX.x - origin.x)).toBeCloseTo(Math.abs(alongZ.y - origin.y), 5);
    expect(Math.abs(alongX.y - origin.y)).toBeCloseTo(0, 5);
    expect(Math.abs(alongZ.x - origin.x)).toBeCloseTo(0, 5);
  });
});
