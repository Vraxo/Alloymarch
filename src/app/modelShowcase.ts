import * as THREE from "three";
import { createBuildingModel, createUnitModel, TEAM_PALETTES } from "../battle/render3d/models";
import type { BuildingKind, TeamId, UnitKind } from "../game/types";

/**
 * Many live turntables on one WebGL context.
 *
 * A roster shows every unit and structure at once. Giving each card its own
 * renderer would open twenty contexts — past what browsers will hand out — and
 * a still image would not show the shapes. Instead one canvas sits behind the
 * grid and is drawn per card with a scissor/viewport rectangle, so each tile
 * gets its own spinning model at the cost of a single context.
 */

export type ShowcaseSpec =
  | { type: "unit"; kind: UnitKind }
  | { type: "building"; kind: BuildingKind };

interface Slot {
  id: number;
  stage: HTMLElement;
  pivot: THREE.Group;
  model: THREE.Object3D;
  spin: number;
}

const CAMERA_DISTANCE = 1;

export class ShowcaseBoard {
  private readonly host: HTMLElement;
  /** Null when this environment has no WebGL; the page still renders. */
  private readonly renderer: THREE.WebGLRenderer | null;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly slots: Slot[] = [];
  private readonly scratch = new THREE.Box3();
  private frameHandle = 0;
  private lastFrame = 0;
  private disposed = false;
  private nextId = 1;
  private readonly onResize = (): void => this.resize();

  constructor(host: HTMLElement) {
    this.host = host;
    let renderer: THREE.WebGLRenderer | null = null;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
    } catch {
      renderer = null;
    }
    this.renderer = renderer;
    if (renderer) {
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
      renderer.setClearColor(0x000000, 0);
      renderer.setScissorTest(true);
      renderer.domElement.className = "showcase-canvas";
      host.appendChild(renderer.domElement);
    } else {
      host.classList.add("showcase-board-plain");
    }

    this.camera = new THREE.PerspectiveCamera(30, 1, 1, 4000);

    this.scene.add(new THREE.AmbientLight(0xcbd5e0, 1.55));
    const key = new THREE.DirectionalLight(0xffe8c6, 2.7);
    key.position.set(3.2, 6.5, 4.4);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0x7fa4cf, 1.5);
    fill.position.set(-4.2, 2.8, -3.4);
    this.scene.add(fill);
    const low = new THREE.DirectionalLight(0xffb27a, 0.7);
    low.position.set(1.5, -2, 2.5);
    this.scene.add(low);

    window.addEventListener("resize", this.onResize);
    this.resize();
    this.start();
  }

  /** Register a card's empty stage as a viewport for one model. */
  add(stage: HTMLElement, spec: ShowcaseSpec, team: TeamId = 0): number {
    const pivot = new THREE.Group();
    const model = this.buildModel(spec, team);
    pivot.add(model);
    this.scene.add(pivot);
    const id = this.nextId++;
    this.slots.push({ id, stage, pivot, model, spin: Math.random() * Math.PI * 2 });
    this.frameCamera(pivot, model, spec);
    return id;
  }

  remove(id: number): void {
    const index = this.slots.findIndex((slot) => slot.id === id);
    if (index === -1) return;
    const [slot] = this.slots.splice(index, 1);
    this.scene.remove(slot.pivot);
    disposeModel(slot.model);
  }

  private buildModel(spec: ShowcaseSpec, team: TeamId): THREE.Object3D {
    const palette = TEAM_PALETTES[team];
    return spec.type === "unit" ? createUnitModel(spec.kind, palette) : createBuildingModel(spec.kind, palette);
  }

  /**
   * Each model gets its own camera position baked into the pivot, because all
   * of them share one camera. Scaling the pivot to a common on-screen size is
   * simpler and keeps the shared camera orthographic-ish in feel.
   */
  private frameCamera(pivot: THREE.Group, model: THREE.Object3D, _spec: ShowcaseSpec): void {
    const bounds = this.scratch.setFromObject(model);
    const sphere = bounds.getBoundingSphere(new THREE.Sphere());
    const radius = Math.max(6, sphere.radius);
    pivot.position.set(0, 0, 0);
    // Lift the model so it sits on the tile floor and centre it horizontally.
    const center = bounds.getCenter(new THREE.Vector3());
    model.position.x -= center.x;
    model.position.z -= center.z;
    model.position.y -= bounds.min.y;
    pivot.userData.radius = radius;
  }

  private start(): void {
    if (this.disposed || this.frameHandle) return;
    this.lastFrame = performance.now();
    this.frameHandle = requestAnimationFrame(this.frame);
  }

  private frame = (now: number): void => {
    if (this.disposed) return;
    const dt = Math.min(0.05, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    this.draw(dt);
    this.frameHandle = requestAnimationFrame(this.frame);
  };

  private draw(dt: number): void {
    if (!this.renderer) return;
    const canvasRect = this.renderer.domElement.getBoundingClientRect();
    const width = canvasRect.width;
    const height = canvasRect.height;
    if (width < 2 || height < 2) return;
    this.renderer.setScissor(0, 0, width, height);
    this.renderer.setViewport(0, 0, width, height);
    this.renderer.clear();

    const pixelRatio = this.renderer.getPixelRatio();
    for (const slot of this.slots) {
      const rect = slot.stage.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8) continue;
      // Skip cards scrolled out of the panel.
      if (rect.bottom < canvasRect.top || rect.top > canvasRect.bottom) continue;
      slot.spin += dt * 0.5;
      slot.pivot.rotation.y = slot.spin;

      // Scissor/viewport are in device pixels with a bottom-left origin.
      const x = (rect.left - canvasRect.left) * pixelRatio;
      const y = (canvasRect.bottom - rect.bottom) * pixelRatio;
      const w = rect.width * pixelRatio;
      const h = rect.height * pixelRatio;

      this.scene.updateMatrixWorld();
      const radius = slot.pivot.userData.radius as number;
      const distance = radius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2));
      this.camera.position.set(distance * 0.42, distance * 0.55, distance * 0.86);
      this.camera.lookAt(0, radius * 0.42, 0);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();

      // Only the current slot's model is visible for its own draw.
      for (const other of this.slots) other.pivot.visible = other === slot;
      this.renderer.setScissor(x, y, w, h);
      this.renderer.setViewport(x, y, w, h);
      this.renderer.render(this.scene, this.camera);
    }
  }

  resize(): void {
    if (!this.renderer) return;
    const rect = this.host.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width));
    const height = Math.max(1, Math.round(rect.height));
    this.renderer.setSize(width, height, false);
    this.renderer.domElement.style.width = `${width}px`;
    this.renderer.domElement.style.height = `${height}px`;
  }

  destroy(): void {
    this.disposed = true;
    if (this.frameHandle) cancelAnimationFrame(this.frameHandle);
    this.frameHandle = 0;
    window.removeEventListener("resize", this.onResize);
    for (const slot of this.slots) disposeModel(slot.model);
    this.slots.length = 0;
    this.renderer?.dispose();
    this.renderer?.forceContextLoss();
    this.renderer?.domElement.remove();
  }
}

function disposeModel(model: THREE.Object3D): void {
  model.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    child.geometry.dispose();
    const material = child.material;
    if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
    else material.dispose();
  });
}

export { CAMERA_DISTANCE };
