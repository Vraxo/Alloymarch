import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  clampSpectatorFocus,
  fitSpectatorZoom,
  spectatorBounds,
  stepSpectatorCamera,
  SPECTATOR_MAX_PAN_SPEED,
  type SpectatorViewport
} from "../../src/app/spectatorCamera";
import { createBattleCamera, placeBattleCamera } from "../../src/battle/render3d/camera";

const viewport: SpectatorViewport = {
  worldWidth: 3584,
  worldHeight: 2816,
  viewportWidth: 1280,
  viewportHeight: 720,
  viewHeight: 1080,
  zoom: 0.84,
  margin: 32
};

describe("spectator camera framing", () => {
  it("clamps the focus so the viewport stays over terrain", () => {
    const bounds = spectatorBounds(viewport);
    for (const point of [
      { x: 0, y: 0 },
      { x: viewport.worldWidth, y: viewport.worldHeight },
      { x: -900, y: 6000 }
    ]) {
      const focus = clampSpectatorFocus(point, viewport);
      expect(focus.x - bounds.halfWidth).toBeGreaterThanOrEqual(0);
      expect(focus.x + bounds.halfWidth).toBeLessThanOrEqual(viewport.worldWidth);
      expect(focus.y - bounds.halfDepth).toBeGreaterThanOrEqual(0);
      expect(focus.y + bounds.halfDepth).toBeLessThanOrEqual(viewport.worldHeight);
    }
  });

  it("leaves an in-bounds focus untouched", () => {
    expect(clampSpectatorFocus({ x: 1792, y: 1408 }, viewport)).toEqual({ x: 1792, y: 1408 });
  });

  it("centres a map smaller than the viewport", () => {
    const focus = clampSpectatorFocus({ x: 0, y: 0 }, { ...viewport, worldWidth: 1000, worldHeight: 800 });
    expect(focus).toEqual({ x: 500, y: 400 });
  });

  it("accounts for ultrawide screens rather than using a fixed margin", () => {
    const wide = { ...viewport, viewportWidth: 3440, viewportHeight: 1440 };
    const narrow = { ...viewport, viewportWidth: 1024, viewportHeight: 768 };
    expect(spectatorBounds(wide).halfWidth).toBeGreaterThan(spectatorBounds(narrow).halfWidth);
    expect(spectatorBounds(wide).minX).toBeGreaterThan(spectatorBounds(narrow).minX);
  });

  it("zooms in when a very wide display would otherwise expose the sides", () => {
    const superWide = { ...viewport, viewportWidth: 3840, viewportHeight: 1080 };
    const zoom = fitSpectatorZoom(superWide, viewport.zoom);
    expect(zoom).toBeGreaterThan(viewport.zoom);
    expect(spectatorBounds({ ...superWide, zoom }).minX).toBeLessThanOrEqual(
      spectatorBounds({ ...superWide, zoom }).maxX
    );
  });

  it("keeps the preferred zoom when it already fits", () => {
    expect(fitSpectatorZoom(viewport, viewport.zoom)).toBe(viewport.zoom);
  });

  it("moves at a bounded cinematic speed and never overshoots", () => {
    const step = stepSpectatorCamera({ x: 0, y: 0 }, { x: 4000, y: 0 }, 1 / 60);
    expect(step.x).toBeLessThanOrEqual(SPECTATOR_MAX_PAN_SPEED / 60 + 1e-9);
    const settle = stepSpectatorCamera({ x: 0, y: 0 }, { x: 10, y: 0 }, 1);
    expect(settle).toEqual({ x: 10, y: 0 });
    expect(stepSpectatorCamera({ x: 4, y: 5 }, { x: 4, y: 5 }, 1)).toEqual({ x: 4, y: 5 });
  });

  it("matches the real projection's ground footprint", () => {
    const bounds = spectatorBounds(viewport);
    const camera = createBattleCamera(viewport.viewHeight, viewport.viewportWidth / viewport.viewportHeight);
    placeBattleCamera(camera, { x: 1792, y: 1408 }, viewport.viewHeight, viewport.zoom);
    camera.updateMatrixWorld(true);

    const origin = new THREE.Vector3(1792, 0, 1408).project(camera);
    const east = new THREE.Vector3(1792 + bounds.halfWidth, 0, 1408).project(camera);
    const south = new THREE.Vector3(1792, 0, 1408 + bounds.halfDepth).project(camera);
    expect(Math.abs(east.x - origin.x)).toBeCloseTo(1, 4);
    expect(Math.abs(south.y - origin.y)).toBeCloseTo(1, 4);
  });
});
