import * as THREE from "three";
import { SVGRenderer } from "three/examples/jsm/renderers/SVGRenderer.js";
import type { BuildingKind, TeamId, UnitKind } from "../../game/types";
import { createBuildingModel, createUnitModel, paletteForCommander } from "./models";

/**
 * Command-card structure and unit snapshots.
 *
 * The button shows the same procedural model the battlefield uses, rendered
 * once and cached — no second WebGL context, no baked art assets.
 *
 * Three's software SVGRenderer is used for the geometry, but its lighting is
 * thrown away: it normalises each directional light's world *position* and
 * ignores `intensity` for the ambient term, so every face of every model came
 * out near white. Instead this bakes a per-face Gouraud shade into a vertex
 * colour attribute, keyed to each material's own colour (team paint, gunmetal,
 * canvas, glass), and lets the renderer emit those colours unchanged.
 */

const cache = new Map<string, string | null>();
let renderer: SVGRenderer | null | undefined;

/** Direction of the key light, in world space, normalised. */
const KEY_LIGHT = new THREE.Vector3(-0.55, 0.92, 0.62).normalize();
/** Direction of the cool fill from the opposite side. */
const FILL_LIGHT = new THREE.Vector3(0.75, 0.35, -0.55).normalize();
const AMBIENT = 0.3;
const KEY_STRENGTH = 0.62;
const FILL_STRENGTH = 0.15;

function getRenderer(): SVGRenderer | null {
  if (renderer !== undefined) return renderer;
  if (typeof document === "undefined") {
    renderer = null;
    return renderer;
  }
  try {
    renderer = new SVGRenderer();
    renderer.setSize(144, 144);
    // SVGRenderer's setClearColor takes only a colour — it writes
    // `style.backgroundColor` and drops any alpha argument, so a "transparent"
    // clear still painted every card solid black. Clear is removed after each
    // render instead (see below), leaving the button panel showing through.
  } catch {
    renderer = null;
  }
  return renderer;
}

/**
 * Bake a lit colour for every vertex of every mesh in `root`.
 *
 * Each mesh keeps its material's colour (a hull plate keeps its paint, a barrel
 * keeps its steel) and only the *shading* is replaced, so the card looks like
 * the real unit instead of a white plastic stand-in.
 */
function bakeVertexShading(root: THREE.Object3D): void {
  const normalMatrix = new THREE.Matrix3();
  const worldNormal = new THREE.Vector3();
  const shaded = new THREE.Color();
  const base = new THREE.Color();

  root.updateMatrixWorld(true);
  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    const geometry = child.geometry.clone();
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    const first = materials[0];
    const materialColor =
      first && "color" in first && first.color instanceof THREE.Color ? first.color : new THREE.Color(0x9aa0a4);
    // Emissive materials (lamps, glass, engine glow) keep some of their own
    // light so they still read as lit on the card.
    const emissive =
      first && "emissive" in first && first.emissive instanceof THREE.Color ? first.emissive : new THREE.Color(0x000000);

    geometry.computeVertexNormals();
    const normals = geometry.getAttribute("normal");
    const position = geometry.getAttribute("position");
    const colors = new Float32Array(position.count * 3);
    normalMatrix.getNormalMatrix(child.matrixWorld);
    base.copy(materialColor);

    for (let index = 0; index < position.count; index += 1) {
      worldNormal
        .set(normals.getX(index), normals.getY(index), normals.getZ(index))
        .applyMatrix3(normalMatrix)
        .normalize();
      const key = Math.max(0, worldNormal.dot(KEY_LIGHT)) * KEY_STRENGTH;
      const fill = Math.max(0, worldNormal.dot(FILL_LIGHT)) * FILL_STRENGTH;
      // A slight upward bias keeps top faces readable when the camera looks
      // down at the model.
      const sky = AMBIENT + Math.max(0, worldNormal.y) * 0.1;
      const light = Math.min(1.08, key + fill + sky);
      shaded.copy(base).multiplyScalar(light);
      // Self-lit parts (lamps, windows, engine glow) keep a trace of their own
      // light at this size, but only where the material actually glows.
      const glow = Math.max(emissive.r, emissive.g, emissive.b);
      if (glow > 0.05) shaded.add(emissive.clone().multiplyScalar(0.35 * glow));
      // Slight gamma lift so dark trim keeps its edges rather than crushing to
      // black, but no more than that — the card must stay darker than paper.
      colors[index * 3] = Math.min(1, Math.pow(shaded.r, 0.95));
      colors[index * 3 + 1] = Math.min(1, Math.pow(shaded.g, 0.95));
      colors[index * 3 + 2] = Math.min(1, Math.pow(shaded.b, 0.95));
    }
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));

    child.geometry = geometry;
    // MeshBasicMaterial makes SVGRenderer emit `material.color * vertexColor`
    // with no lighting at all, which is exactly the baked shade above.
    child.material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      side: first && "side" in first ? (first.side as THREE.Side) : THREE.FrontSide
    });
  });
}

/**
 * Aim the camera at the model and pull it in until the projected silhouette
 * fills most of the square.
 *
 * The camera has to be positioned before shading is baked (the shade is keyed
 * to the world normals, which the rotation changes), and it is fitted from the
 * real screen-space extent of the geometry rather than from a bounding sphere,
 * because a flat structure's sphere is far larger than what the camera sees.
 */
function fitCamera(model: THREE.Object3D, camera: THREE.PerspectiveCamera, direction: THREE.Vector3): void {
  model.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(model);
  const center = bounds.getCenter(new THREE.Vector3());
  const sphere = bounds.getBoundingSphere(new THREE.Sphere());

  // Every vertex of the model, in world space. Fitting to the box instead let a
  // single tall antenna define the frame, so the structure itself shrank into a
  // corner; the real silhouette is what the card has to hold.
  const points: THREE.Vector3[] = [];
  const vertex = new THREE.Vector3();
  model.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    const position = child.geometry.getAttribute("position");
    if (!position) return;
    for (let index = 0; index < position.count; index += 1) {
      vertex.fromBufferAttribute(position, index).applyMatrix4(child.matrixWorld);
      points.push(vertex.clone());
    }
  });
  if (points.length === 0) return;

  const target = 0.9; // fraction of the half-frame the model should span
  const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  let distance = sphere.radius / tan;
  const focus = center.clone();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  const projected = new THREE.Vector3();

  const frame = (): { extent: number; cx: number; cy: number } => {
    camera.position.copy(focus).addScaledVector(direction, distance);
    camera.lookAt(focus);
    camera.updateMatrixWorld(true);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const point of points) {
      projected.copy(point).project(camera);
      if (!Number.isFinite(projected.x) || !Number.isFinite(projected.y)) continue;
      minX = Math.min(minX, projected.x);
      maxX = Math.max(maxX, projected.x);
      minY = Math.min(minY, projected.y);
      maxY = Math.max(maxY, projected.y);
    }
    if (!Number.isFinite(minX)) return { extent: 0, cx: 0, cy: 0 };
    return {
      extent: Math.max(maxX - minX, maxY - minY) / 2,
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2
    };
  };

  for (let pass = 0; pass < 8; pass += 1) {
    const { extent, cx, cy } = frame();
    if (extent <= 0) break;
    // Slide the focus so the silhouette is centred. One NDC unit spans
    // `distance * tan` world units at the focus plane.
    right.setFromMatrixColumn(camera.matrixWorld, 0);
    up.setFromMatrixColumn(camera.matrixWorld, 1);
    const halfHeight = distance * tan;
    focus.addScaledVector(right, cx * halfHeight);
    focus.addScaledVector(up, cy * halfHeight);
    // Then solve for the distance that makes the extent hit the target.
    distance *= extent / target;
  }

  camera.position.copy(focus).addScaledVector(direction, distance);
  camera.lookAt(focus);
  camera.updateMatrixWorld(true);
}

export function modelPreviewMarkup(
  key: string,
  build: () => THREE.Object3D,
  team: TeamId
): string | null {
  const cacheKey = `${key}:${team}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey) ?? null;

  const svgRenderer = getRenderer();
  if (!svgRenderer) return null;

  try {
    const model = build();
    // Three-quarter view: a straight-on pose hides every side face and turns
    // the model into a flat silhouette.
    model.rotation.y = Math.PI / 4;

    // Fit the *rotated* model to the frame, then render. A bounding sphere
    // alone over-estimates a wide, flat structure and left the card half empty.
    const camera = new THREE.PerspectiveCamera(28, 1, 1, 4000);
    const direction = new THREE.Vector3(0.62, 0.66, 0.86).normalize();
    fitCamera(model, camera, direction);

    bakeVertexShading(model);

    const scene = new THREE.Scene();
    // One flat ambient so SVGRenderer's own lighting contributes nothing; the
    // shade is already baked into the vertex colours.
    scene.add(new THREE.AmbientLight(0xffffff, 0));
    scene.add(model);
    // SVGRenderer never touches the matrix world, so without this it renders
    // with the camera still at the origin and the model falls off the frame.
    camera.updateMatrixWorld(true);
    scene.updateMatrixWorld(true);

    svgRenderer.render(scene, camera);
    const svg = svgRenderer.domElement;
    svg.style.removeProperty("background-color");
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

/**
 * Structure snapshot for build and upgrade buttons. `slot` picks the
 * commander's palette, so a button on a blue army's card shows blue structures.
 */
export function buildingPreviewMarkup(
  kind: BuildingKind,
  team: TeamId = 0,
  slot?: number
): string | null {
  return modelPreviewMarkup(
    `${kind}:${slot ?? "team"}`,
    () => createBuildingModel(kind, paletteForCommander(slot, team)),
    team
  );
}

/** Unit snapshot for production buttons. */
export function unitPreviewMarkup(kind: UnitKind, team: TeamId = 0, slot?: number): string | null {
  return modelPreviewMarkup(
    `${kind}:${slot ?? "team"}`,
    () => createUnitModel(kind, paletteForCommander(slot, team)),
    team
  );
}
