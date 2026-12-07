import * as THREE from "three";
import { SVGRenderer } from "three/examples/jsm/renderers/SVGRenderer.js";
import type { BuildingKind, TeamId, UnitKind } from "../../game/types";
import { createBuildingModel, createUnitModel, TEAM_PALETTES } from "./models";

/**
 * Command-card structure snapshots.
 *
 * The same procedural models used on the battlefield are rendered once through
 * Three's software SVG renderer and cached. This keeps the card honest — the
 * button shows the actual structure silhouette and team colours — without
 * opening a second WebGL context or shipping pre-baked image assets.
 */

const cache = new Map<string, string | null>();
let renderer: SVGRenderer | null | undefined;

function getRenderer(): SVGRenderer | null {
  if (renderer !== undefined) return renderer;
  if (typeof document === "undefined") {
    renderer = null;
    return renderer;
  }
  try {
    renderer = new SVGRenderer();
    renderer.setSize(144, 144);
    renderer.setClearColor(new THREE.Color(0x11150f), 1);
  } catch {
    renderer = null;
  }
  return renderer;
}

/**
 * Command-card snapshots come from the same procedural models the battlefield
 * uses, rendered once through Three's software SVG renderer. Structures and
 * units share this path so a production button shows the real vehicle.
 */
export function modelPreviewMarkup(
  key: string,
  build: () => THREE.Object3D,
  team: TeamId
): string | null {
  const cacheKey = `${key}:${team}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey) ?? null;

  const svgRenderer = getRenderer();
  if (!svgRenderer) {
    cache.set(key, null);
    return null;
  }

  try {
    const scene = new THREE.Scene();
    scene.add(new THREE.AmbientLight(0xb8b2a4, 1.35));
    const sun = new THREE.DirectionalLight(0xffe0b0, 2.4);
    sun.position.set(-2, 4, 3);
    scene.add(sun);
    const rim = new THREE.DirectionalLight(0x6f8fb5, 1.2);
    rim.position.set(3, 2, -2);
    scene.add(rim);

    const model = build();
    model.rotation.y = Math.PI / 4;
    scene.add(model);

    const bounds = new THREE.Box3().setFromObject(model);
    const center = bounds.getCenter(new THREE.Vector3());
    const sphere = bounds.getBoundingSphere(new THREE.Sphere());
    const camera = new THREE.PerspectiveCamera(30, 1, 1, 4000);
    const distance = (sphere.radius / Math.sin(THREE.MathUtils.degToRad(15))) * 0.66;
    const direction = new THREE.Vector3(0.66, 0.6, 0.95).normalize();
    camera.position.copy(center).addScaledVector(direction, distance);
    camera.lookAt(center);

    svgRenderer.render(scene, camera);
    const svg = svgRenderer.domElement;
    svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const markup = svg.outerHTML;

    scene.remove(model);
    cache.set(cacheKey, markup);
    return markup;
  } catch {
    cache.set(cacheKey, null);
    return null;
  }
}

/** Structure snapshot for build and upgrade buttons. */
export function buildingPreviewMarkup(kind: BuildingKind, team: TeamId = 0): string | null {
  return modelPreviewMarkup(kind, () => createBuildingModel(kind, TEAM_PALETTES[team]), team);
}

/** Unit snapshot for production buttons. */
export function unitPreviewMarkup(kind: UnitKind, team: TeamId = 0): string | null {
  return modelPreviewMarkup(kind, () => createUnitModel(kind, TEAM_PALETTES[team]), team);
}
