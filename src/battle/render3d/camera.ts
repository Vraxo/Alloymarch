import * as THREE from "three";
import type { Vec2 } from "../../game/types";

/**
 * Battlefield camera geometry.
 *
 * The camera looks down at the ground at an angle so structures read as 3D
 * objects. A tilted orthographic camera foreshortens depth, which made square
 * world tiles project as visibly rectangular cells. Scale the vertical
 * half-frustum by the sine of the camera's elevation angle: the ground then
 * uses the same pixels-per-world-unit on both axes, while the tilted view and
 * model heights are preserved.
 */

export const CAMERA_DISTANCE = 760;
export const CAMERA_TILT_RATIO = 0.62;
const CAMERA_NEAR = 1;
const CAMERA_FAR = 8000;

export function cameraTilt(viewHeight: number): number {
  return viewHeight * CAMERA_TILT_RATIO;
}

/** Sine of the camera's elevation above the ground plane. */
export function groundPitchScale(viewHeight: number): number {
  const tilt = cameraTilt(viewHeight);
  return CAMERA_DISTANCE / Math.hypot(CAMERA_DISTANCE, tilt);
}

export function createBattleCamera(viewHeight: number, aspect: number): THREE.OrthographicCamera {
  const halfHeight = viewHeight / 2;
  const halfDepth = halfHeight * groundPitchScale(viewHeight);
  const camera = new THREE.OrthographicCamera(
    -halfHeight * aspect,
    halfHeight * aspect,
    halfDepth,
    -halfDepth,
    CAMERA_NEAR,
    CAMERA_FAR
  );
  camera.zoom = 1;
  camera.updateProjectionMatrix();
  return camera;
}

export function resizeBattleCamera(camera: THREE.OrthographicCamera, viewHeight: number, aspect: number): void {
  const halfHeight = viewHeight / 2;
  const halfDepth = halfHeight * groundPitchScale(viewHeight);
  camera.left = -halfHeight * aspect;
  camera.right = halfHeight * aspect;
  camera.top = halfDepth;
  camera.bottom = -halfDepth;
  camera.updateProjectionMatrix();
}

export function placeBattleCamera(
  camera: THREE.OrthographicCamera,
  target: Vec2,
  viewHeight: number,
  zoom: number
): void {
  const tilt = cameraTilt(viewHeight);
  camera.position.set(target.x, CAMERA_DISTANCE, target.y + tilt);
  camera.lookAt(target.x, 0, target.y);
  camera.zoom = zoom;
  camera.updateProjectionMatrix();
}
