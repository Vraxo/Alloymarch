import * as THREE from "three";
import { buildingDefinition, buildingLevel } from "../../content/buildings";
import { unitDefinition } from "../../content/units";
import type {
  BuildingKind,
  BuildingState,
  Effect,
  EntityState,
  MatchMap,
  Projectile,
  TeamId,
  UnitKind,
  UnitState,
  Vec2
} from "../../game/types";
import { isPlannedStructure } from "../../game/construction";
import { buildingTileAnchor } from "../../game/placement";
import { paletteForCommander } from "./models";
import { createBattleCamera, placeBattleCamera, resizeBattleCamera } from "./camera";
import { resolveQuality, type QualitySettings, type QualityTier } from "../quality";
import { createTerrain, type TerrainView } from "./terrain";
import {
  applyBuildingLevelVisuals,
  createBuildingModel,
  createUnitModel,
  TEAM_PALETTES,
  type TeamPalette
} from "./models";
import type { MatchView } from "../viewState";
import { renderableEntities } from "../viewState";
import { clampSpectatorFocus } from "../../app/spectatorCamera";

/**
 * Three.js battlefield.
 *
 * The renderer consumes only `MatchView` snapshots: it creates and recycles
 * meshes, smooths transforms between network updates, draws fog, projectiles
 * and transient effects, and answers picking queries. It never mutates the
 * simulation.
 */

interface EntityVisual {
  group: THREE.Group;
  turret: THREE.Object3D | null;
  rotor: THREE.Object3D | null;
  category: "unit" | "building";
  team: TeamId;
  /** Deployment pad of the owner, which decides the selection ring colour. */
  spawnSlot: number | null;
  kind: string;
  level: number;
  x: number;
  y: number;
  facing: number;
  /** Visual hull heading, driven by actual travel; the turret follows `aim`. */
  hullFacing: number;
  /** Smoothed weapon bearing, in the same space as `hullFacing`. */
  aim: number;
  targetX: number;
  targetY: number;
  targetFacing: number;
  ghost: boolean;
  scaffold: THREE.Object3D | null;
  height: number;
  /** Eases idle turret scanning out while the weapon is firing. */
  scanBlend: number;
  /** Solid materials, faded while the structure is under construction. */
  buildMaterials: THREE.MeshStandardMaterial[];
  /** Model colours before any planned/construction tint is applied. */
  buildColors: THREE.Color[];
  buildAlpha: number;
  buildPlanned: boolean;
  scaffoldMaterial: THREE.LineBasicMaterial | null;
  /** Barrel meshes that kick back on a shot (alternating multi-barrel fire). */
  barrels: THREE.Object3D[];
  /** Which visible barrel fired last; advances on every shot. */
  barrelIndex: number;
  /** 1 → fully recoiled, decays to 0 over the following frames. */
  barrelKick: number;
  /** Cooldown reading from the previous frame, used to detect a shot. */
  lastCooldown: number;
}

interface ProjectileVisual {
  mesh: THREE.Object3D;
  lastX: number;
  lastY: number;
}

interface EffectVisual {
  object: THREE.Object3D;
  age: number;
  ttl: number;
  baseScale: number;
  fade: THREE.Material[];
  /** Explosion sub-parts animate independently of the shared scale ramp. */
  blast?: {
    radius: number;
    flash: THREE.Mesh;
    fireball: THREE.Mesh;
    /** Inner, hotter core that outlives the flash and keeps depth in the ball. */
    core: THREE.Mesh;
    ring: THREE.Mesh;
    embers: THREE.Group;
    smoke: THREE.Mesh[];
    /** Point light so the blast actually lights the ground around it. */
    light: THREE.PointLight;
  };
}

interface PulseVisual {
  group: THREE.Group;
  ring: THREE.Mesh;
  ringMaterial: THREE.MeshBasicMaterial;
  disc: THREE.Mesh;
  discMaterial: THREE.MeshBasicMaterial;
  /** Delayed echo ring that gives the ping a crisp two-beat cadence. */
  trail: THREE.Mesh;
  trailMaterial: THREE.MeshBasicMaterial;
  age: number;
  ttl: number;
}

export const AIR_VISUAL_HEIGHT = 250;
const FOG_UNSEEN_ALPHA = 0.8;
const FOG_EXPLORED_ALPHA = 0.36;
const FOG_RESOLUTION = 6;
/** Extra fog beyond the playfield so its rectangle is never visible. */
const FOG_SKIRT_TILES = 3;
/** Repaint the animated wisps at a low, deliberate cadence. */
const FOG_ANIMATION_INTERVAL = 0.11;
/** Time constant for tiles fading in or out as vision changes. */
const FOG_ALPHA_TAU = 0.24;
// The fog is a ground-aligned overlay, not a raised sheet. Raising it produced
// parallax at the top and bottom of the screen, so the overlay visibly missed
// the terrain. Depth testing is disabled instead: fog only has alpha where the
// player has no vision, and covering tall props there is correct.
const FOG_PLANE_HEIGHT = 0.5;
/** Cool blueprint colour for paid-but-not-yet-started structures. */
const PLANNED_BLUEPRINT = 0x7cc4e8;

export class BattleScene {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.OrthographicCamera;
  readonly renderer: THREE.WebGLRenderer;
  /** The tier this scene was built with; the host may step it down live. */
  quality: QualitySettings;
  readonly viewHeight = 1080;

  /** The element the canvas lives in; re-parented by the cached menu backdrop. */
  private container: HTMLElement;
  private readonly map: MatchMap;
  private readonly team: TeamId;
  private readonly palette: TeamPalette;
  private readonly terrain: TerrainView;
  private readonly entityLayer = new THREE.Group();
  private readonly projectileLayer = new THREE.Group();
  private readonly effectLayer = new THREE.Group();
  private readonly selectionLayer = new THREE.Group();
  private readonly entities = new Map<number, EntityVisual>();
  private readonly projectiles = new Map<number, ProjectileVisual>();
  private readonly effectVisuals = new Map<number, EffectVisual>();
  /** Burnt-out vehicle hulls, keyed by the wreck effect id. */
  private readonly wrecks = new Map<number, { object: THREE.Object3D; material: THREE.MeshStandardMaterial }>();
  private readonly pulses: PulseVisual[] = [];
  private readonly pulseRingGeometry = new THREE.RingGeometry(0.82, 1, 48);
  private readonly pulseDiscGeometry = new THREE.CircleGeometry(1, 48);
  private readonly selectionRings = new Map<number, THREE.Mesh>();
  /** Weapon/aura range circles shown under selected structures. */
  private readonly rangeRings = new Map<number, { ring: THREE.Mesh; disc: THREE.Mesh }>();
  private readonly rangeRingGeometry = new THREE.RingGeometry(0.977, 1, 128);
  private readonly rangeDiscGeometry = new THREE.CircleGeometry(1, 96);
  private readonly queueMarkerGroup = new THREE.Group();
  private readonly queueRingGeometry = new THREE.RingGeometry(0.9, 1, 28);
  private readonly queueRingMaterial = new THREE.MeshBasicMaterial({
    color: 0xffc27a,
    transparent: true,
    opacity: 0.62,
    side: THREE.DoubleSide,
    depthWrite: false
  });
  private readonly queueBadgeTextures = new Map<number, THREE.CanvasTexture>();
  private readonly queueBadgeMaterials = new Map<number, THREE.SpriteMaterial>();
  private queueMarkerSignature = "";
  private readonly destinationPositions = new Float32Array(512 * 6);
  private readonly destinationGeometry = new THREE.BufferGeometry();
  private readonly destinationLines: THREE.LineSegments;
  private readonly buildBeamCapacity = 96;
  private readonly buildBeams: THREE.InstancedMesh;
  private readonly repairBeamCapacity = 144;
  private readonly repairBeams: THREE.InstancedMesh;
  private readonly builderRepairBeamCapacity = 96;
  private readonly builderRepairBeams: THREE.InstancedMesh;
  private readonly beamMatrix = new THREE.Matrix4();
  private readonly beamQuaternion = new THREE.Quaternion();
  private readonly beamStart = new THREE.Vector3();
  private readonly beamEnd = new THREE.Vector3();
  private readonly beamDirection = new THREE.Vector3();
  private readonly beamMid = new THREE.Vector3();
  private readonly beamScale = new THREE.Vector3();
  private readonly beamUp = new THREE.Vector3(0, 1, 0);
  private readonly fogCanvas: HTMLCanvasElement;
  private readonly fogTexture: THREE.CanvasTexture;
  private readonly fogMesh: THREE.Mesh;
  private fogPaintedAt = -1;
  private fogLastSync = 0;
  private fogAlpha: Float32Array;
  private fogAlphaReady = false;
  private fogTransitioning = false;
  private readonly placementGrid: THREE.Group;
  private readonly ghostGroup: THREE.Group;
  private readonly ghostMaterial: THREE.MeshBasicMaterial;
  private readonly ghostEdgeMaterial: THREE.LineBasicMaterial;
  private ghostModelMaterials: THREE.Material[] = [];
  /** Untinted model colours, restored when the footprint becomes placeable. */
  private ghostModelColors = new Map<THREE.MeshStandardMaterial, THREE.Color>();
  private ghostGeometries: THREE.BufferGeometry[] = [];
  private readonly raycaster = new THREE.Raycaster();
  private readonly groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private target: THREE.Vector3;
  private cameraZoom = 1;
  private elapsed = 0;
  private fogDirty = true;
  private ghostKind: BuildingKind | null = null;
  private ghostValid = false;
  private pointerWorld: Vec2 | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private sunLight: THREE.DirectionalLight | null = null;
  private disposed = false;

  constructor(container: HTMLElement, map: MatchMap, team: TeamId, quality?: QualityTier) {
    this.container = container;
    this.map = map;
    this.team = team;
    this.palette = TEAM_PALETTES[team];
    this.quality = resolveQuality(quality);

    this.renderer = new THREE.WebGLRenderer({
      antialias: this.quality.antialias,
      powerPreference: "high-performance"
    });
    // Cap the pixel ratio: on a phone the device ratio can be 3, which triples
    // the pixels the GPU has to shade for every single frame.
    this.renderer.setPixelRatio(this.quality.pixelRatio);
    // `updateStyle: false` matters: the stylesheet already sizes the canvas to
    // 100% of its host, and letting three write inline width/height in pixels
    // would pin the drawing surface to whatever size it had on the first frame.
    // Subsequent `resize()` calls deliberately skip the style update, so the
    // canvas would never grow with the window.
    this.renderer.setSize(container.clientWidth, container.clientHeight, false);
    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.style.height = "100%";
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    // Lift the exposure: the battlefield was reading almost black at the
    // default camera height, which buried the unit silhouettes.
    this.renderer.toneMappingExposure = 1.32;
    this.renderer.shadowMap.enabled = this.quality.shadows;
    this.renderer.shadowMap.type = this.quality.softShadows ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    this.renderer.domElement.className = "battle-canvas";
    container.appendChild(this.renderer.domElement);

    // Daylight sky rather than a near-black void, and fog that only reaches in
    // at the map edges so the terrain keeps its colour.
    this.scene.background = new THREE.Color(0x1b242a);
    this.scene.fog = new THREE.Fog(
      0x1b242a,
      3600,
      this.quality.viewDistance
    );

    const aspect = Math.max(0.2, container.clientWidth / Math.max(1, container.clientHeight));
    this.camera = createBattleCamera(this.viewHeight, aspect);
    const initialTarget = this.clampCameraTarget({ x: map.spawns[team].x, y: map.spawns[team].y });
    this.target = new THREE.Vector3(initialTarget.x, 0, initialTarget.y);
    this.updateCameraTransform();

    const ambient = new THREE.AmbientLight(0xc9c4b4, 0.78);
    this.scene.add(ambient);
    const hemisphere = new THREE.HemisphereLight(0xbcd2e8, 0x5d4b34, 1.12);
    this.scene.add(hemisphere);
    const sun = new THREE.DirectionalLight(0xffe6bd, 2.0);
    // Real cast shadows give the low-poly battlefield depth; the old flat
    // black circles under each model read as stacked sprites.
    const mapWidth = map.width * map.tileSize;
    const mapHeight = map.height * map.tileSize;
    sun.position.set(mapWidth / 2 - 900, 1500, mapHeight / 2 + 700);
    sun.target.position.set(mapWidth / 2, 0, mapHeight / 2);
    // The shadow rig follows the quality tier: a phone gets no shadow pass at
    // all, and a mid-range device gets a quarter-size map.
    sun.castShadow = this.quality.shadows;
    sun.shadow.mapSize.set(this.quality.shadowMapSize, this.quality.shadowMapSize);
    sun.shadow.camera.left = -2600;
    sun.shadow.camera.right = 2600;
    sun.shadow.camera.top = 2600;
    sun.shadow.camera.bottom = -2600;
    sun.shadow.camera.near = 100;
    sun.shadow.camera.far = 3600;
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 5;
    sun.shadow.camera.updateProjectionMatrix();
    this.scene.add(sun, sun.target);
    const rim = new THREE.DirectionalLight(0x8fb0d4, 0.72);
    rim.position.set(800, 700, -900);
    this.scene.add(rim);
    this.sunLight = sun;

    this.terrain = createTerrain(map);
    this.scene.add(this.terrain.group);
    this.placementGrid = createPlacementGrid(map);
    this.placementGrid.visible = false;
    this.scene.add(this.placementGrid);
    this.scene.add(this.entityLayer);
    this.scene.add(this.projectileLayer);
    this.scene.add(this.effectLayer);
    this.scene.add(this.selectionLayer);

    this.destinationGeometry.setAttribute("position", new THREE.BufferAttribute(this.destinationPositions, 3));
    this.destinationGeometry.setDrawRange(0, 0);
    this.destinationLines = new THREE.LineSegments(
      this.destinationGeometry,
      new THREE.LineBasicMaterial({
        color: this.palette.glow,
        transparent: true,
        opacity: 0.4,
        depthWrite: false
      })
    );
    this.destinationLines.frustumCulled = false;
    this.selectionLayer.add(this.destinationLines);
    this.queueMarkerGroup.visible = false;
    this.selectionLayer.add(this.queueMarkerGroup);

    this.buildBeams = createBeamMesh(0xffc47a, this.buildBeamCapacity);
    this.scene.add(this.buildBeams);
    this.repairBeams = createBeamMesh(0x7dffb0, this.repairBeamCapacity);
    this.scene.add(this.repairBeams);
    this.builderRepairBeams = createBeamMesh(0x5dff9a, this.builderRepairBeamCapacity);
    this.scene.add(this.builderRepairBeams);

    this.fogAlpha = new Float32Array(map.width * map.height);
    this.fogCanvas = document.createElement("canvas");
    this.fogCanvas.width = (map.width + FOG_SKIRT_TILES * 2) * FOG_RESOLUTION;
    this.fogCanvas.height = (map.height + FOG_SKIRT_TILES * 2) * FOG_RESOLUTION;
    this.fogTexture = new THREE.CanvasTexture(this.fogCanvas);
    this.fogTexture.minFilter = THREE.LinearFilter;
    this.fogTexture.magFilter = THREE.LinearFilter;
    this.fogMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(
        (map.width + FOG_SKIRT_TILES * 2) * map.tileSize,
        (map.height + FOG_SKIRT_TILES * 2) * map.tileSize
      ),
      new THREE.MeshBasicMaterial({
        map: this.fogTexture,
        transparent: true,
        depthWrite: false,
        depthTest: false,
        opacity: 1
      })
    );
    this.fogMesh.rotation.x = -Math.PI / 2;
    this.fogMesh.position.set(
      (map.width * map.tileSize) / 2,
      FOG_PLANE_HEIGHT,
      (map.height * map.tileSize) / 2
    );
    this.fogMesh.renderOrder = 5;
    this.scene.add(this.fogMesh);

    this.ghostGroup = new THREE.Group();
    this.ghostGroup.visible = false;
    this.scene.add(this.ghostGroup);
    this.ghostMaterial = new THREE.MeshBasicMaterial({
      color: 0x74ffa8,
      transparent: true,
      opacity: 0.24,
      depthWrite: false
    });
    this.ghostEdgeMaterial = new THREE.LineBasicMaterial({ color: 0x74ffa8, transparent: true, opacity: 0.9 });

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
  }

  /**
   * Step the renderer down (or up) without rebuilding the scene. Used by the
   * frame-budget watcher when a device cannot hold the current settings.
   */
  applyQuality(tier: QualityTier): void {
    this.quality = resolveQuality(tier);
    this.renderer.setPixelRatio(this.quality.pixelRatio);
    this.renderer.shadowMap.enabled = this.quality.shadows;
    this.renderer.shadowMap.type = this.quality.softShadows ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    if (this.sunLight) {
      this.sunLight.castShadow = this.quality.shadows;
      this.sunLight.shadow.mapSize.set(this.quality.shadowMapSize, this.quality.shadowMapSize);
      // A resized shadow map needs a fresh target on the next frame.
      this.sunLight.shadow.map?.dispose();
      this.sunLight.shadow.map = null;
    }
    if (this.scene.fog instanceof THREE.Fog) this.scene.fog.far = this.quality.viewDistance;
    this.resize();
  }

  /**
   * Adopt a new host element. The menu reuses one attract scene across screens
   * by moving its canvas, so the size observer has to follow it — otherwise it
   * keeps watching a detached node and the canvas stops reacting to the window.
   */
  setHost(host: HTMLElement): void {
    if (this.container === host) return;
    this.container = host;
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver.observe(host);
    }
    this.resize();
  }

  resize(): void {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (width === 0 || height === 0) return;
    const aspect = width / height;
    resizeBattleCamera(this.camera, this.viewHeight, aspect);
    this.renderer.setSize(width, height, false);
    const target = this.clampCameraTarget(this.targetPoint);
    this.target.x = target.x;
    this.target.z = target.y;
    this.updateCameraTransform();
  }

  /**
   * Keep the visible ground rectangle inside the playfield. At extreme
   * zoom-out the viewport is wider than the map, so the camera centres rather
   * than exposing empty out-of-bounds ground on one side.
   */
  private clampCameraTarget(point: Vec2): Vec2 {
    if (!this.container) return point;
    return clampSpectatorFocus(point, {
      worldWidth: this.map.width * this.map.tileSize,
      worldHeight: this.map.height * this.map.tileSize,
      viewportWidth: Math.max(1, this.container.clientWidth),
      viewportHeight: Math.max(1, this.container.clientHeight),
      viewHeight: this.viewHeight,
      zoom: this.cameraZoom,
      margin: 0
    });
  }

  /* ---------------- Camera ---------------- */

  private updateCameraTransform(): void {
    placeBattleCamera(this.camera, { x: this.target.x, y: this.target.z }, this.viewHeight, this.cameraZoom);
  }

  get targetPoint(): Vec2 {
    return { x: this.target.x, y: this.target.z };
  }

  panByWorld(dx: number, dy: number): void {
    const target = this.clampCameraTarget({ x: this.target.x + dx, y: this.target.z + dy });
    this.target.x = target.x;
    this.target.z = target.y;
    this.updateCameraTransform();
  }

  focus(point: Vec2): void {
    const target = this.clampCameraTarget(point);
    this.target.x = target.x;
    this.target.z = target.y;
    this.updateCameraTransform();
  }

  focusMap(): void {
    this.focus({ x: (this.map.width * this.map.tileSize) / 2, y: (this.map.height * this.map.tileSize) / 2 });
    this.cameraZoom = 0.72;
    this.updateCameraTransform();
  }

  zoomBy(factor: number, maxZoom = 2.2): void {
    this.cameraZoom = Math.min(maxZoom, Math.max(0.42, this.cameraZoom * factor));
    const target = this.clampCameraTarget(this.targetPoint);
    this.target.x = target.x;
    this.target.z = target.y;
    this.updateCameraTransform();
  }

  get zoom(): number {
    return this.cameraZoom;
  }

  centerOnView(): { x: number; y: number } {
    return { x: this.target.x, y: this.target.z };
  }

  /* ---------------- Picking ---------------- */

  screenToWorld(clientX: number, clientY: number): Vec2 | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const point = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(point, this.camera);
    const intersection = new THREE.Vector3();
    const hit = this.raycaster.ray.intersectPlane(this.groundPlane, intersection);
    if (!hit) return null;
    return { x: intersection.x, y: intersection.z };
  }

  worldToScreen(x: number, y: number, z = 0): { x: number; y: number } {
    const vector = new THREE.Vector3(x, z, y).project(this.camera);
    const rect = this.renderer.domElement.getBoundingClientRect();
    return {
      x: rect.left + ((vector.x + 1) / 2) * rect.width,
      y: rect.top + ((-vector.y + 1) / 2) * rect.height
    };
  }

  /**
   * Footprint of one entity on screen, in pixels. The real models are boxes
   * and hulls, not discs, so picking tests the projected silhouette rect of the
   * model (scaled from its unit radius) rather than a circular halo that could
   * either overreach into a neighbour or shrink below the visible body.
   */
  pickRect(entity: EntityState): { left: number; right: number; top: number; bottom: number } | null {
    const air = entity.category === "unit" && unitDefinition(entity.kind).domain === "air";
    const centre = this.worldToScreen(entity.x, entity.y, air ? AIR_VISUAL_HEIGHT : entity.category === "building" ? 20 : 10);
    const perPixel = (this.viewHeight / this.cameraZoom) / Math.max(1, this.container.clientHeight);
    const radius = entity.radius;
    const worldWidth = radius * (air ? 2.6 : entity.category === "building" ? 2.2 : 2.1);
    const worldHeight = radius * (air ? 1.4 : 1.1) + (air ? AIR_VISUAL_HEIGHT * 0.3 : 16);
    const halfWidth = worldWidth / perPixel / 2;
    const halfHeight = worldHeight / perPixel / 2;
    return {
      left: centre.x - halfWidth,
      right: centre.x + halfWidth,
      top: centre.y - halfHeight,
      bottom: centre.y + halfHeight
    };
  }

  pickEntity(clientX: number, clientY: number, entities: EntityState[], padding = 1): number | null {
    // 1. A click inside a projected hull wins immediately. Among overlapping
    //    hulls the nearest centre takes it, so a builder parked against a tank
    //    stays individually clickable.
    let hullId: number | null = null;
    let hullScore = Infinity;
    for (const entity of entities) {
      const rect = this.pickRect(entity);
      if (!rect) continue;
      if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) continue;
      const air = entity.category === "unit" && unitDefinition(entity.kind).domain === "air";
      const centre = this.worldToScreen(entity.x, entity.y, air ? AIR_VISUAL_HEIGHT : entity.category === "building" ? 20 : 10);
      const score = Math.hypot(centre.x - clientX, centre.y - clientY) - (entity.category === "building" ? 6 : 0);
      if (score < hullScore) {
        hullScore = score;
        hullId = entity.id;
      }
    }
    if (hullId !== null) return hullId;

    // 2. Near-miss tolerance: a tight halo (about half a hull) around the same
    //    rect, so a click just outside a fast-moving tank still lands.
    let bestId: number | null = null;
    let bestScore = Infinity;
    for (const entity of entities) {
      const air = entity.category === "unit" && unitDefinition(entity.kind).domain === "air";
      const screen = this.worldToScreen(
        entity.x,
        entity.y,
        air ? AIR_VISUAL_HEIGHT : entity.category === "building" ? 20 : 12
      );
      const distance = Math.hypot(screen.x - clientX, screen.y - clientY);
      // Small support units (especially builders) were easy to miss because
      // their hull radius is tiny at normal zoom. Give every ground unit a
      // generous click halo while keeping structures and aircraft distinct.
      const threshold =
        (air
          ? Math.max(36, this.entityScreenRadius(entity) * 2.6)
          : entity.category === "building"
            ? Math.max(28, this.entityScreenRadius(entity) * 1.1)
            : Math.max(28, this.entityScreenRadius(entity) * 1.8)) * padding;
      if (distance > threshold) continue;
      // Engineers are the smallest models on the field; bias picking toward
      // them so a builder sharing a tank's silhouette stays clickable.
      const builderBias = entity.category === "unit" && unitDefinition(entity.kind).builder ? 6 : 0;
      const score = distance - (entity.category === "building" ? 10 : 0) - builderBias;
      if (score < bestScore) {
        bestScore = score;
        bestId = entity.id;
      }
    }
    return bestId;
  }

  private entityScreenRadius(entity: EntityState): number {
    const radiusWorld = entity.category === "building" ? entity.radius * 0.9 : entity.radius;
    const worldPerPixel = (this.viewHeight / this.cameraZoom) / Math.max(1, this.container.clientHeight);
    return radiusWorld / worldPerPixel;
  }

  /* ---------------- Placement preview ---------------- */

  setPlacement(kind: BuildingKind | null): void {
    this.ghostKind = kind;
    this.placementGrid.visible = kind !== null;
    this.clearGhostPreview();
    if (!kind) {
      this.ghostGroup.visible = false;
      return;
    }
    const def = buildingDefinition(kind);
    const width = def.footprint.w * this.map.tileSize;
    const height = def.footprint.h * this.map.tileSize;
    const pad = new THREE.Mesh(new THREE.PlaneGeometry(width, height), this.ghostMaterial);
    pad.rotation.x = -Math.PI / 2;
    pad.position.y = 1;
    this.ghostGroup.add(pad);
    this.ghostGeometries.push(pad.geometry);

    const box = new THREE.BoxGeometry(width, 36, height);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(box), this.ghostEdgeMaterial);
    edges.position.y = 18;
    this.ghostGroup.add(edges);
    this.ghostGeometries.push(edges.geometry);
    box.dispose();

    // Show the real structure as a translucent hologram. Its materials are
    // cloned from the cached model so only the preview becomes transparent.
    const model = createBuildingModel(kind, this.palette);
    cloneModelMaterials(model);
    const materials = new Set<THREE.Material>();
    model.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      child.castShadow = false;
      child.receiveShadow = false;
      if (child.name === "shadow") child.visible = false;
      const list = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of list) {
        material.transparent = true;
        material.opacity = 0.42;
        material.depthWrite = false;
        materials.add(material);
      }
    });
    this.ghostModelMaterials = [...materials];
    this.ghostModelColors.clear();
    for (const material of this.ghostModelMaterials) {
      if (material instanceof THREE.MeshStandardMaterial) {
        this.ghostModelColors.set(material, material.color.clone());
      }
    }
    this.ghostGroup.add(model);
    this.ghostGroup.visible = false;
  }

  private clearGhostPreview(): void {
    for (const material of this.ghostModelMaterials) material.dispose();
    this.ghostModelMaterials = [];
    this.ghostModelColors.clear();
    for (const geometry of this.ghostGeometries) geometry.dispose();
    this.ghostGeometries = [];
    this.ghostGroup.clear();
  }

  setGhostValidity(valid: boolean): void {
    this.ghostValid = valid;
    const color = valid ? 0x74ffa8 : 0xff5a4a;
    this.ghostMaterial.color.setHex(color);
    this.ghostEdgeMaterial.color.setHex(color);
    // The hologram itself turns red alongside the pad, so an unaffordable or
    // blocked footprint reads as "cannot place" from anywhere on the map.
    for (const [material, original] of this.ghostModelColors) {
      material.color.setHex(valid ? original.getHex() : 0xff5a4a);
    }
  }

  updatePointer(world: Vec2 | null): void {
    this.pointerWorld = world;
    if (!this.ghostKind || !world) {
      this.ghostGroup.visible = false;
      return;
    }
    const def = buildingDefinition(this.ghostKind);
    const anchor = buildingTileAnchor(this.map, world.x, world.y, def.footprint);
    this.ghostGroup.position.set(
      (anchor.tileX + def.footprint.w / 2) * this.map.tileSize,
      0,
      (anchor.tileY + def.footprint.h / 2) * this.map.tileSize
    );
    this.ghostGroup.visible = true;
  }

  get ghostAnchor(): { tileX: number; tileY: number } | null {
    if (!this.ghostKind || !this.pointerWorld) return null;
    return buildingTileAnchor(this.map, this.pointerWorld.x, this.pointerWorld.y, buildingDefinition(this.ghostKind).footprint);
  }

  get pointer(): Vec2 | null {
    return this.pointerWorld;
  }

  /**
   * Expanding ground ripple at a committed destination. Purely visual: the
   * controller calls it after a move/attack/rally command has been accepted.
   */
  pulseAt(x: number, y: number, color = 0xffd27a): void {
    if (this.disposed) return;
    const group = new THREE.Group();
    group.position.set(x, 2.6, y);
    group.renderOrder = 12;

    const ringMaterial = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending
    });
    const ring = new THREE.Mesh(this.pulseRingGeometry, ringMaterial);
    ring.rotation.x = -Math.PI / 2;
    ring.renderOrder = 13;

    const discMaterial = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending
    });
    const disc = new THREE.Mesh(this.pulseDiscGeometry, discMaterial);
    disc.rotation.x = -Math.PI / 2;
    disc.position.y = -0.4;
    disc.renderOrder = 12;

    group.add(disc, ring);
    this.effectLayer.add(group);
    // Snappy ping: a bright, quick double ring instead of a slow soft bloom.
    // The second ring trails by 90 ms so the marker reads as a hard confirmation.
    const trailMaterial = ringMaterial.clone();
    const trail = new THREE.Mesh(this.pulseRingGeometry, trailMaterial);
    trail.rotation.x = -Math.PI / 2;
    trail.renderOrder = 13;
    group.add(trail);
    this.pulses.push({
      group,
      ring,
      ringMaterial,
      disc,
      discMaterial,
      trail,
      trailMaterial,
      age: 0,
      ttl: 0.38
    });
  }

  private updatePulses(dt: number): void {
    for (let index = this.pulses.length - 1; index >= 0; index -= 1) {
      const pulse = this.pulses[index];
      pulse.age += dt;
      const progress = Math.min(1, pulse.age / pulse.ttl);
      // Fast-out easing: most of the expansion happens in the first third, so
      // the ping reads instantly instead of drifting outward for a second.
      const ease = 1 - Math.pow(1 - progress, 4);
      pulse.ring.scale.setScalar(6 + ease * 40);
      pulse.ringMaterial.opacity = Math.pow(1 - progress, 1.6) * 1;
      pulse.disc.scale.setScalar(2 + ease * 12);
      pulse.discMaterial.opacity = Math.pow(1 - progress, 2.4) * 0.3;
      const trailProgress = Math.max(0, Math.min(1, (pulse.age - 0.09) / pulse.ttl));
      const trailEase = 1 - Math.pow(1 - trailProgress, 4);
      pulse.trail.scale.setScalar(5 + trailEase * 30);
      pulse.trailMaterial.opacity = pulse.age < 0.09 ? 0 : Math.pow(1 - trailProgress, 1.6) * 0.8;
      if (progress < 1) continue;
      this.effectLayer.remove(pulse.group);
      pulse.ringMaterial.dispose();
      pulse.discMaterial.dispose();
      pulse.trailMaterial.dispose();
      this.pulses.splice(index, 1);
    }
  }

  /* ---------------- Entities ---------------- */

  sync(view: MatchView, dt: number): void {
    if (this.disposed) return;
    this.elapsed += dt;
    this.terrain.update(dt);
    const renderables = renderableEntities(view);
    const alive = new Set<number>();

    for (const entity of renderables) {
      alive.add(entity.id);
      let visual = this.entities.get(entity.id);
      const ghost = !view.entities.has(entity.id);
      if (!visual) {
        visual = this.createVisual(entity, ghost, this.commanderSlot(entity, view));
        this.entities.set(entity.id, visual);
        this.entityLayer.add(visual.group);
      }
      this.updateVisual(visual, entity, ghost, view, dt);
    }

    for (const [id, visual] of this.entities) {
      if (alive.has(id)) continue;
      this.entityLayer.remove(visual.group);
      for (const material of visual.buildMaterials) material.dispose();
      disposeGroup(visual.group, false);
      this.entities.delete(id);
      const ring = this.selectionRings.get(id);
      if (ring) {
        this.selectionLayer.remove(ring);
        ring.geometry.dispose();
        (ring.material as THREE.Material).dispose();
        this.selectionRings.delete(id);
      }
      this.disposeRangeRing(id);
    }

    this.syncWrecks(view);
    this.updateConstructionBeams(view);
    this.updateBuilderRepairBeams(view);
    this.updateRepairBeams(view);
    this.syncProjectiles(view);
    this.syncEffects(view, dt);
    this.updatePulses(dt);
    this.syncSelection(view);
    this.updateDestinationLines(view);
    this.updateBuilderQueues(view);
    for (const marker of this.queueMarkerGroup.children) {
      if (marker.userData.kind === "ring") marker.rotation.z = this.elapsed * 0.55;
    }
    this.syncFog(view);
    this.ghostGroup.visible = this.ghostKind !== null && this.pointerWorld !== null;
    this.ghostMaterial.opacity = 0.22 + Math.sin(this.elapsed * 4) * 0.05;
    const ghostOpacity = 0.38 + Math.sin(this.elapsed * 4) * 0.05;
    for (const material of this.ghostModelMaterials) material.opacity = ghostOpacity;
    void this.ghostValid;
  }

  /**
   * Which deployment pad an entity's owner holds. Drives the per-commander
   * colour, so two commanders on the same alignment still read as separate
   * armies. Falls back to the viewer's own slot, then to the team palette.
   */
  private commanderSlot(entity: EntityState, view: MatchView): number | undefined {
    const owner = view.players.find((player) => player.id === entity.ownerId);
    return owner?.spawnSlot;
  }

  private createVisual(entity: EntityState, ghost: boolean, spawnSlot?: number): EntityVisual {
    const palette = paletteForCommander(spawnSlot, entity.team);
    const group =
      entity.category === "unit"
        ? createUnitModel(entity.kind, palette)
        : createBuildingModel(entity.kind, palette);
    // Building materials are cached and shared by the model factory; clone them
    // per structure so construction translucency cannot tint other entities.
    if (entity.category === "building") cloneModelMaterials(group);
    const turret = (group.getObjectByName("turret") ?? null) as THREE.Object3D | null;
    const rotor = (group.getObjectByName("rotor") ?? null) as THREE.Object3D | null;
    const buildMaterials = new Set<THREE.MeshStandardMaterial>();
    group.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      const material = child.material;
      const list = Array.isArray(material) ? material : [material];
      for (const entry of list) if (entry instanceof THREE.MeshStandardMaterial) buildMaterials.add(entry);
    });
    let scaffold: THREE.Object3D | null = null;
    let scaffoldMaterial: THREE.LineBasicMaterial | null = null;

    if (entity.category === "building" && !entity.built) {
      const def = buildingDefinition(entity.kind);
      const box = new THREE.BoxGeometry(def.footprint.w * this.map.tileSize * 0.8, 40, def.footprint.h * this.map.tileSize * 0.8);
      scaffoldMaterial = new THREE.LineBasicMaterial({
        color: isPlannedStructure(entity) ? PLANNED_BLUEPRINT : 0xffb35c,
        transparent: true,
        opacity: 0.6
      });
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(box), scaffoldMaterial);
      edges.position.y = 30;
      box.dispose();
      scaffold = edges;
      group.add(scaffold);
    }

    if (ghost) tintGhost(group, true);
    if (entity.category === "building") applyBuildingLevelVisuals(group, entity.level);

    const height =
      entity.category === "unit" && unitDefinition(entity.kind).domain === "air" ? AIR_VISUAL_HEIGHT : 0;
    // Named barrel meshes recoil on a shot; multi-barrel turrets alternate.
    const barrels: THREE.Object3D[] = [];
    const barrelNames = new Set(["barrel-single", "barrel-multi", "barrel-centre", "barrel-arty", "barrel-flame"]);
    group.traverse((child) => {
      if (!barrelNames.has(child.name)) return;
      barrels.push(child);
      child.userData.baseX = child.position.x;
    });
    return {
      group,
      turret,
      rotor,
      category: entity.category,
      team: entity.team,
      spawnSlot: spawnSlot ?? null,
      kind: entity.kind,
      level: entity.category === "building" ? entity.level : 0,
      x: entity.x,
      y: entity.y,
      facing: entity.facing,
      hullFacing: entity.facing,
      aim: entity.category === "unit" ? entity.aim : entity.facing,
      targetX: entity.x,
      targetY: entity.y,
      targetFacing: entity.facing,
      ghost,
      scaffold,
      height,
      scanBlend: 0,
      buildMaterials: [...buildMaterials],
      buildColors: [...buildMaterials].map((material) => material.color.clone()),
      buildAlpha: 0,
      buildPlanned: false,
      scaffoldMaterial,
      barrels,
      barrelIndex: 0,
      barrelKick: 0,
      lastCooldown: entity.cooldown
    };
  }

  private updateVisual(
    visual: EntityVisual,
    entity: EntityState,
    ghost: boolean,
    _view: MatchView,
    dt: number
  ): void {
    if (visual.ghost !== ghost) {
      tintGhost(visual.group, ghost);
      visual.ghost = ghost;
    }

    visual.targetX = entity.x;
    visual.targetY = entity.y;
    // Turret aim comes from the simulation's weapon bearing; hull heading comes
    // from movement. Aircraft have no separate turret, so they aim nose-first.
    const aim = entity.category === "unit" ? entity.aim : entity.facing;
    visual.targetFacing = aim;
    const previousX = visual.x;
    const previousY = visual.y;
    const smoothing = 1 - Math.exp(-dt * (this.team === entity.team ? 18 : 10));
    visual.x += (visual.targetX - visual.x) * smoothing;
    visual.y += (visual.targetY - visual.y) * smoothing;
    // Ground hulls are rendered from their *travel*, never from simulation
    // angles. A tank stopped and shooting holds its chassis still while only
    // the turret swings, which is what stops the whole vehicle from reading as
    // erratic when it swaps targets.
    const travelX = visual.x - previousX;
    const travelY = visual.y - previousY;
    const travel = Math.hypot(travelX, travelY);
    const air = entity.category === "unit" && unitDefinition(entity.kind).domain === "air";
    // Aircraft are always nose-first, so they do follow their heading.
    if (air) visual.facing = lerpAngle(visual.facing, entity.facing, 1 - Math.exp(-dt * 12));
    visual.aim = lerpAngle(visual.aim, aim, 1 - Math.exp(-dt * 16));
    if (travel > 0.04) {
      const desiredHull = Math.atan2(travelY, travelX);
      visual.hullFacing = lerpAngle(visual.hullFacing, desiredHull, 1 - Math.exp(-dt * 14));
    }

    const building: BuildingState | null = entity.category === "building" ? entity : null;
    if (building && visual.level !== building.level) {
      applyBuildingLevelVisuals(visual.group, building.level);
      visual.level = building.level;
    }
    let yOffset = visual.height;
    if (air) yOffset += Math.sin(this.elapsed * 3 + entity.id) * 3;

    visual.group.position.set(visual.x, yOffset, visual.y);
    // Units turn their hull; structures keep a fixed base and rotate the turret.
    if (entity.category === "unit") {
      // Aircraft models are built nose-forward along +Z, ground hulls along +X.
      if (air) {
        visual.group.rotation.y = Math.PI / 2 - visual.facing;
        if (visual.turret) visual.turret.rotation.y = 0;
      } else {
        visual.group.rotation.y = -visual.hullFacing;
        if (visual.turret) visual.turret.rotation.y = visual.hullFacing - visual.aim;
      }
    } else if (visual.turret) {
      // Defence turrets sweep their heads when idle so the base feels alive.
      const scans =
        entity.kind === "turret" || entity.kind === "aa-turret" || entity.kind === "laser-defense";
      const idle = scans && entity.cooldown <= 0.05;
      visual.scanBlend = Math.max(0, Math.min(1, visual.scanBlend + (idle ? dt * 0.5 : -dt * 5)));
      const scan = scans
        ? (Math.sin(this.elapsed * 0.42 + entity.id * 1.7) * 0.38 +
            Math.sin(this.elapsed * 0.17 + entity.id * 0.9) * 0.16) *
          visual.scanBlend
        : 0;
      visual.turret.rotation.y = -visual.facing + scan;
    }

    if (visual.rotor) visual.rotor.rotation.y += dt * 26;

    // Shot detection drives the barrel recoil: cooldown jumps back up the
    // instant a weapon fires, so advance to the next visible barrel and kick
    // it rearward. Twin and triple cannon groups alternate; single, artillery
    // and flame mounts simply rock back on every shot.
    if (entity.cooldown > visual.lastCooldown + 0.005) {
      const visible = visual.barrels.filter((barrel) => barrel.visible);
      visual.barrelIndex = visible.length > 0 ? (visual.barrelIndex + 1) % visible.length : 0;
      visual.barrelKick = 1;
    }
    visual.lastCooldown = entity.cooldown;
    if (visual.barrelKick > 0) visual.barrelKick = Math.max(0, visual.barrelKick - dt * 9);
    if (visual.barrels.length > 0) {
      const visible = visual.barrels.filter((barrel) => barrel.visible);
      const active = visible.length > 0 ? visible[visual.barrelIndex % visible.length] : null;
      for (const barrel of visual.barrels) {
        const baseX = (barrel.userData.baseX as number | undefined) ?? barrel.position.x;
        barrel.position.x = baseX - (barrel === active ? visual.barrelKick * 7 : 0);
      }
    }

    if (building) {
      const planned = isPlannedStructure(building);
      const progress = building.built ? 1 : Math.max(0.08, building.buildProgress);
      const scale = 0.25 + progress * 0.75;
      visual.group.scale.y = scale;
      if (visual.scaffold) {
        visual.scaffold.visible = !building.built;
        // Plans keep a full-height wireframe cage even though the ghost model
        // is still a low stump, so a queued build reads at a glance.
        visual.scaffold.scale.y = planned ? 1 / Math.max(0.001, scale) : 1;
        visual.scaffold.position.y = planned ? 34 / Math.max(0.001, scale) : 30;
      }
      visual.group.position.y = 0;
      this.applyConstructionAppearance(visual, building, planned, progress);
    }
  }

  private applyConstructionAppearance(
    visual: EntityVisual,
    building: BuildingState,
    planned: boolean,
    progress: number
  ): void {
    const built = building.built;
    const alpha = built ? 1 : planned ? 0.14 : 0.22 + progress * 0.58;
    if (Math.abs(visual.buildAlpha - alpha) < 0.01 && visual.buildPlanned === planned) return;
    visual.buildAlpha = alpha;
    visual.buildPlanned = planned;
    for (let index = 0; index < visual.buildMaterials.length; index += 1) {
      const material = visual.buildMaterials[index];
      material.transparent = !built;
      material.opacity = alpha;
      material.depthWrite = built;
      if (planned) material.color.setHex(PLANNED_BLUEPRINT);
      else material.color.copy(visual.buildColors[index]);
      material.needsUpdate = true;
    }
    if (visual.scaffoldMaterial) {
      visual.scaffoldMaterial.color.setHex(planned ? PLANNED_BLUEPRINT : 0xffb35c);
      visual.scaffoldMaterial.opacity = planned ? 0.5 : 0.6;
    }
  }

  private setBeam(
    mesh: THREE.InstancedMesh,
    index: number,
    startX: number,
    startY: number,
    startZ: number,
    endX: number,
    endY: number,
    endZ: number,
    width = 1.15
  ): boolean {
    this.beamStart.set(startX, startY, startZ);
    this.beamEnd.set(endX, endY, endZ);
    this.beamDirection.subVectors(this.beamEnd, this.beamStart);
    const length = this.beamDirection.length();
    if (length < 0.001) return false;
    this.beamQuaternion.setFromUnitVectors(this.beamUp, this.beamDirection.normalize());
    this.beamMid.addVectors(this.beamStart, this.beamEnd).multiplyScalar(0.5);
    this.beamScale.set(width, length, width);
    this.beamMatrix.compose(this.beamMid, this.beamQuaternion, this.beamScale);
    mesh.setMatrixAt(index, this.beamMatrix);
    return true;
  }

  private updateConstructionBeams(view: MatchView): void {
    const buildersByTarget = new Map<number, UnitState[]>();
    const renderables = renderableEntities(view);
    for (const entity of renderables) {
      if (entity.category !== "unit" || entity.order.mode !== "build" || entity.order.targetId === null) continue;
      const list = buildersByTarget.get(entity.order.targetId) ?? [];
      list.push(entity);
      buildersByTarget.set(entity.order.targetId, list);
    }

    let count = 0;
    search: for (const building of renderables) {
      if (building.category !== "building" || building.built) continue;
      const builders = buildersByTarget.get(building.id);
      if (!builders) continue;
      const progress = Math.max(0.08, building.buildProgress);
      for (const builder of builders) {
        const spec = unitDefinition(builder.kind).builder;
        if (!spec) continue;
        if (Math.hypot(builder.x - building.x, builder.y - building.y) > spec.range + building.radius + 8) continue;
        const origin = this.entities.get(builder.id);
        const sx = origin?.x ?? builder.x;
        const sz = origin?.y ?? builder.y;
        // The three beams share one emitter, then trace a slow helical scan
        // across the unfinished shell so they read as a projection sweep.
        for (let beam = 0; beam < 3; beam += 1) {
          if (count >= this.buildBeamCapacity) break search;
          const phase = this.elapsed * 2.6 + builder.id * 1.37 + beam * 2.094;
          const orbit = phase + Math.sin(this.elapsed * 0.9 + beam) * 0.35;
          const spread = building.radius * (0.34 + beam * 0.08);
          const height = 16 + progress * Math.min(112, building.radius * 0.9) + Math.sin(phase * 1.3) * 7;
          const added = this.setBeam(
            this.buildBeams,
            count,
            sx,
            30,
            sz,
            building.x + Math.cos(orbit) * spread,
            height,
            building.y + Math.sin(orbit) * spread,
            0.62
          );
          if (added) count += 1;
        }
      }
    }

    this.buildBeams.count = count;
    this.buildBeams.instanceMatrix.needsUpdate = true;
    (this.buildBeams.material as THREE.MeshBasicMaterial).opacity = 0.62 + Math.sin(this.elapsed * 9) * 0.16;
  }

  /**
   * Engineering repair beams for builders (not Repair Bays). They deliberately
   * use the same three-beam language as construction, but thinner and green.
   * Every beam starts at the builder's emitter and terminates inside the
   * target's silhouette; a damaged friendly unit under repair can therefore
   * never paint light onto empty ground.
   */
  private updateBuilderRepairBeams(view: MatchView): void {
    const renderables = renderableEntities(view);
    const byId = new Map(renderables.map((entity) => [entity.id, entity]));
    let count = 0;
    search: for (const builder of renderables) {
      if (builder.category !== "unit" || builder.order.mode !== "repair" || builder.order.targetId === null) continue;
      const target = byId.get(builder.order.targetId);
      if (!target || target.team !== builder.team) continue;
      if (target.hp >= target.maxHp) continue;
      const spec = unitDefinition(builder.kind).builder;
      if (!spec) continue;
      if (Math.hypot(builder.x - target.x, builder.y - target.y) > spec.range + target.radius + 8) continue;
      const origin = this.entities.get(builder.id);
      const sx = origin?.x ?? builder.x;
      const sz = origin?.y ?? builder.y;
      // Follow the renderer's smoothed target transform so the beam tip stays
      // on the hull even while the repaired unit is being eased between ticks.
      const targetVisual = this.entities.get(target.id);
      const targetX = targetVisual?.x ?? target.x;
      const targetZ = targetVisual?.y ?? target.y;
      const targetIsAir = target.category === "unit" && unitDefinition(target.kind).domain === "air";
      const targetY = target.category === "unit" ? (targetIsAir ? 46 : 18) : 20 + Math.min(70, target.radius * 0.4);
      const spread = target.radius * 0.5;
      for (let beam = 0; beam < 3; beam += 1) {
        if (count >= this.builderRepairBeamCapacity) break search;
        const phase = this.elapsed * 3.6 + builder.id * 0.9 + beam * 2.094;
        const orbit = phase + Math.sin(this.elapsed * 1.4 + beam) * 0.45;
        const added = this.setBeam(
          this.builderRepairBeams,
          count,
          sx,
          28,
          sz,
          targetX + Math.cos(orbit) * spread,
          targetY + Math.sin(orbit * 1.6 + beam) * (target.radius * 0.22),
          targetZ + Math.sin(orbit) * spread,
          0.5
        );
        if (added) count += 1;
      }
    }
    this.builderRepairBeams.count = count;
    this.builderRepairBeams.instanceMatrix.needsUpdate = true;
    (this.builderRepairBeams.material as THREE.MeshBasicMaterial).opacity = 0.64 + Math.sin(this.elapsed * 7.5) * 0.16;
  }

  private updateRepairBeams(view: MatchView): void {
    const current = [...view.entities.values()];
    const targets = current.filter((entity) => entity.hp < entity.maxHp || (entity.category === "building" && !entity.built));
    if (targets.length === 0) {
      this.repairBeams.count = 0;
      return;
    }

    let count = 0;
    search: for (const bay of current) {
      if (bay.category !== "building" || !bay.built) continue;
      const aura = buildingLevel(bay.kind, bay.level).repairAura;
      if (!aura) continue;
      for (const target of targets) {
        if (target.team !== bay.team || target.id === bay.id) continue;
        if ((target.x - bay.x) ** 2 + (target.y - bay.y) ** 2 > aura.radius ** 2) continue;
        const unfinished = target.category === "building" && !target.built;
        const beams = unfinished ? 3 : 2;
        const targetY =
          target.category === "unit"
            ? unitDefinition(target.kind).domain === "air"
              ? 46
              : 20
            : 18 + (unfinished ? Math.max(0.12, target.buildProgress) * 90 : 32);
        for (let beam = 0; beam < beams; beam += 1) {
          if (count >= this.repairBeamCapacity) break search;
          const phase = this.elapsed * 3.4 + target.id * 1.31 + beam * 2.094;
          const spread = target.radius * (unfinished ? 0.55 : 0.65);
          const added = this.setBeam(
            this.repairBeams,
            count,
            bay.x,
            72,
            bay.y,
            target.x + Math.sin(phase) * spread,
            targetY + Math.cos(phase * 1.3) * 4,
            target.y + Math.cos(phase * 1.11) * spread,
            0.55
          );
          if (added) count += 1;
        }
      }
    }

    this.repairBeams.count = count;
    this.repairBeams.instanceMatrix.needsUpdate = true;
    (this.repairBeams.material as THREE.MeshBasicMaterial).opacity = 0.52 + Math.sin(this.elapsed * 7) * 0.16;
  }

  private syncProjectiles(view: MatchView): void {
    const alive = new Set<number>();
    for (const projectile of view.projectiles) {
      alive.add(projectile.id);
      let visual = this.projectiles.get(projectile.id);
      if (!visual) {
        const mesh = createProjectileMesh(projectile, this.palette, projectile.team);
        mesh.rotation.y = Math.atan2(-(projectile.targetY - projectile.y), projectile.targetX - projectile.x);
        this.projectileLayer.add(mesh);
        visual = { mesh, lastX: projectile.x, lastY: projectile.y };
        this.projectiles.set(projectile.id, visual);
      }
      const mesh = visual.mesh;
      mesh.position.set(projectile.x, projectile.z, projectile.y);
      const dx = projectile.x - visual.lastX;
      const dy = projectile.y - visual.lastY;
      if (Math.abs(dx) + Math.abs(dy) > 0.01) {
        mesh.rotation.y = Math.atan2(-dy, dx);
      }
      visual.lastX = projectile.x;
      visual.lastY = projectile.y;
    }

    for (const [id, visual] of this.projectiles) {
      if (alive.has(id)) continue;
      this.projectileLayer.remove(visual.mesh);
      disposeGroup(visual.mesh, true);
      this.projectiles.delete(id);
    }
  }

  /**
   * Corpses. A destroyed unit leaves a charred hull lying at its final heading
   * for several seconds, then it fades out. Wrecks never collide, never block
   * vision and never accept clicks: they are scenery.
   */
  private syncWrecks(view: MatchView): void {
    const seen = new Set<number>();
    for (const effect of view.effects) {
      if (effect.kind !== "wreck") continue;
      seen.add(effect.id);
      let wreck = this.wrecks.get(effect.id);
      if (!wreck) {
        const kind = (effect.modelKind ?? "builder") as UnitKind;
        const model = createUnitModel(kind, TEAM_PALETTES[effect.team]);
        // Burn it: single dark material, no team paint, no glow.
        const charred = new THREE.MeshStandardMaterial({
          color: 0x24211f,
          roughness: 0.92,
          metalness: 0.4,
          transparent: true,
          opacity: 1
        });
        model.traverse((child) => {
          if (child instanceof THREE.Mesh) {
            child.material = charred;
            child.castShadow = false;
            child.receiveShadow = true;
          }
        });
        model.rotation.y = Math.PI / 2 - (effect.facing ?? 0);
        model.scale.setScalar(0.92);
        model.position.set(effect.x, 0, effect.y);
        this.effectLayer.add(model);
        wreck = { object: model, material: charred };
        this.wrecks.set(effect.id, wreck);
      }
      // Hold full strength for most of the ttl, then fade in the last 2 s.
      const fade = effect.ttl > 2 ? 1 : Math.max(0, effect.ttl / 2);
      wreck.material.opacity = fade;
    }
    for (const [id, wreck] of this.wrecks) {
      if (seen.has(id)) continue;
      this.effectLayer.remove(wreck.object);
      disposeGroup(wreck.object, true);
      this.wrecks.delete(id);
    }
  }

  private syncEffects(view: MatchView, dt: number): void {
    const seen = new Set<number>();
    for (const effect of view.effects) {
      seen.add(effect.id);
      // Wrecks are static corpses owned by the entity layer, not timed effects.
      if (effect.kind === "wreck") continue;
      let visual = this.effectVisuals.get(effect.id);
      if (!visual) {
        const created = this.createEffectVisual(effect);
        if (!created) continue;
        visual = created;
        this.effectVisuals.set(effect.id, visual);
        this.effectLayer.add(visual.object);
      }
      visual.age += dt;
      const t = Math.min(1, visual.age / Math.max(0.001, visual.ttl));
      if (visual.object instanceof THREE.PointLight) continue;
      if (visual.blast) {
        animateBlast(visual.blast, visual, t);
        continue;
      }
      const scale = visual.baseScale * (0.35 + t * 0.9);
      visual.object.scale.setScalar(scale);
      for (const material of visual.fade) {
        // Every effect material is transparent, so the fade is uniform; the
        // type check only guards the properties we know exist.
        if ("opacity" in material) material.opacity = Math.max(0, 1 - t);
      }
    }

    for (const [id, visual] of this.effectVisuals) {
      const stillPresent = seen.has(id) && visual.age <= visual.ttl;
      if (stillPresent) continue;
      this.effectLayer.remove(visual.object);
      disposeGroup(visual.object, true);
      this.effectVisuals.delete(id);
    }
  }

  private createEffectVisual(effect: Effect): EffectVisual | null {
    const palette = TEAM_PALETTES[effect.team];
    switch (effect.kind) {
      case "explosion": {
        // A blast has to read as a volume, not a sticker. The old version was
        // additive spheres only, which flatten to a bright disc from the
        // battle camera. This build layers a light source, a lit fireball with
        // real shading, soot that occludes it from behind, tumbling debris and
        // a ground scorch, so the explosion keeps depth from any angle.
        const group = new THREE.Group();
        group.position.set(effect.x, 0, effect.y);
        const radius = Math.max(14, effect.radius);

        // Ground scorch: dark, depth-written, sits under everything else and
        // never leaves a floating disc in the air.
        const scorchMaterial = new THREE.MeshBasicMaterial({
          color: 0x140d08,
          transparent: true,
          opacity: 0.55,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2
        });
        const scorch = new THREE.Mesh(new THREE.CircleGeometry(radius * 0.62, 26), scorchMaterial);
        scorch.rotation.x = -Math.PI / 2;
        scorch.position.y = 0.6;
        group.add(scorch);

        // Hot core: an emissive lit sphere, so it has a lit side and a shadow
        // side instead of a flat additive wash.
        const coreMaterial = new THREE.MeshBasicMaterial({
          color: 0xffd9a1,
          transparent: true,
          opacity: 0.95,
          depthWrite: false
        });
        const core = new THREE.Mesh(new THREE.SphereGeometry(1, 14, 12), coreMaterial);
        core.position.y = radius * 0.24;
        core.scale.setScalar(radius * 0.26);
        group.add(core);

        // Fireball: lit, not additive. That is what gives it shading and volume.
        const fireMaterial = new THREE.MeshStandardMaterial({
          color: 0xff7a24,
          emissive: 0xff4d0a,
          emissiveIntensity: 1.15,
          roughness: 0.85,
          metalness: 0,
          transparent: true,
          opacity: 0.94,
          depthWrite: false
        });
        const fireball = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 2), fireMaterial);
        fireball.position.y = radius * 0.3;
        fireball.scale.setScalar(radius * 0.34);
        group.add(fireball);

        // Soot puffs: normal-blended dark shells expanding behind and around
        // the fire, which is what sells the smoke plume.
        const smoke: THREE.Mesh[] = [];
        const smokeCount = 5;
        for (let index = 0; index < smokeCount; index += 1) {
          const smokeMaterial = new THREE.MeshStandardMaterial({
            color: 0x272420,
            roughness: 1,
            metalness: 0,
            transparent: true,
            opacity: 0.5,
            depthWrite: false
          });
          const puff = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 1), smokeMaterial);
          const angle = (index / smokeCount) * Math.PI * 2;
          puff.position.set(Math.cos(angle) * radius * 0.14, radius * 0.2, Math.sin(angle) * radius * 0.14);
          puff.userData.travel = { x: Math.cos(angle) * 0.5, z: Math.sin(angle) * 0.5 };
          puff.scale.setScalar(radius * 0.2);
          smoke.push(puff);
          group.add(puff);
        }

        // Debris: chunky fragments that tumble and fall, giving the eye real
        // parallax against the fireball.
        const debrisMaterial = new THREE.MeshStandardMaterial({
          color: 0x3a332c,
          roughness: 0.9,
          metalness: 0.15,
          transparent: true,
          opacity: 1
        });
        const embers = new THREE.Group();
        embers.name = "embers";
        for (let index = 0; index < 9; index += 1) {
          const angle = (index / 9) * Math.PI * 2 + (index % 3) * 0.24;
          const shard = new THREE.Mesh(
            new THREE.BoxGeometry(radius * 0.07, radius * 0.05, radius * 0.09),
            debrisMaterial
          );
          shard.userData.direction = { x: Math.cos(angle), z: Math.sin(angle) };
          shard.userData.spin = { x: 2 + (index % 4), z: 1.5 + (index % 3) };
          shard.position.set(0, radius * 0.18, 0);
          embers.add(shard);
        }
        group.add(embers);

        // Shockwave: thin ring on the ground, expanding past the fireball.
        const ringMaterial = new THREE.MeshBasicMaterial({
          color: 0xffd2a0,
          transparent: true,
          opacity: 0.85,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending
        });
        const ring = new THREE.Mesh(new THREE.RingGeometry(0.86, 1, 44), ringMaterial);
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 1.4;
        ring.scale.setScalar(radius * 0.4);
        group.add(ring);

        // Dynamic light: the flash actually illuminates nearby hulls and the
        // ground for a beat. Cheap, because it dies with the effect.
        const light = new THREE.PointLight(0xffa457, 3.2, radius * 7, 2);
        light.position.y = radius * 0.4;
        group.add(light);

        return {
          object: group,
          age: 0,
          ttl: 0.85,
          baseScale: 1,
          fade: [coreMaterial, fireMaterial, ringMaterial, debrisMaterial, smoke[0].material as THREE.Material],
          blast: { radius, flash: core, fireball, core, ring, embers, smoke, light }
        };
      }
      case "muzzle": {
        const material = new THREE.MeshBasicMaterial({
          color: 0xfff0c0,
          transparent: true,
          opacity: 0.9,
          depthWrite: false,
          blending: THREE.AdditiveBlending
        });
        const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 6, 6), material);
        mesh.position.set(effect.x, 20, effect.y);
        return { object: mesh, age: 0, ttl: 0.09, baseScale: 7, fade: [material] };
      }
      case "impact": {
        const material = new THREE.MeshBasicMaterial({ color: 0xffcf80, transparent: true, opacity: 0.9, depthWrite: false });
        const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 6, 6), material);
        mesh.position.set(effect.x, 14, effect.y);
        return { object: mesh, age: 0, ttl: 0.2, baseScale: effect.radius, fade: [material] };
      }
      case "death": {
        // A short, dark, normal-blended puff that sits in the wake of the
        // blast. Deliberately not additive: the fire already covers the glow,
        // and this is the soot left behind.
        const group = new THREE.Group();
        group.position.set(effect.x, effect.radius * 0.25, effect.y);
        const materials: THREE.MeshStandardMaterial[] = [];
        for (let index = 0; index < 3; index += 1) {
          const material = new THREE.MeshStandardMaterial({
            color: 0x2b2723,
            roughness: 1,
            metalness: 0,
            transparent: true,
            opacity: 0.62,
            depthWrite: false
          });
          const puff = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 1), material);
          const angle = (index / 3) * Math.PI * 2 + 0.4;
          puff.position.set(Math.cos(angle) * effect.radius * 0.3, 0, Math.sin(angle) * effect.radius * 0.3);
          puff.scale.setScalar(effect.radius * 0.5);
          puff.userData.drift = { x: Math.cos(angle), z: Math.sin(angle) };
          group.add(puff);
          materials.push(material);
        }
        return {
          object: group,
          age: 0,
          ttl: 1.1,
          baseScale: 1,
          fade: materials
        };
      }
      case "beam": {
        const from = new THREE.Vector3(effect.fromX ?? effect.x, (effect.fromZ ?? 18) + 4, effect.fromY ?? effect.y);
        const to = new THREE.Vector3(effect.x, 12, effect.y);
        const direction = to.clone().sub(from);
        const length = direction.length();
        const material = new THREE.MeshBasicMaterial({
          color: palette.glow,
          transparent: true,
          opacity: 0.95,
          blending: THREE.AdditiveBlending,
          depthWrite: false
        });
        const mesh = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 2.2, length, 6), material);
        mesh.position.copy(from.clone().add(to).multiplyScalar(0.5));
        mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
        return { object: mesh, age: 0, ttl: 0.16, baseScale: 1, fade: [material] };
      }
      case "intercept": {
        const from = new THREE.Vector3(effect.fromX ?? effect.x, (effect.fromZ ?? 40) + 4, effect.fromY ?? effect.y);
        const to = new THREE.Vector3(effect.x, effect.z + 2, effect.y);
        const direction = to.clone().sub(from);
        const material = new THREE.MeshBasicMaterial({
          color: 0xff8a6a,
          transparent: true,
          opacity: 0.9,
          blending: THREE.AdditiveBlending,
          depthWrite: false
        });
        const mesh = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.8, direction.length(), 4), material);
        mesh.position.copy(from.clone().add(to).multiplyScalar(0.5));
        mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
        return { object: mesh, age: 0, ttl: 0.22, baseScale: 1, fade: [material] };
      }
      case "repair": {
        const material = new THREE.MeshBasicMaterial({
          color: 0x7dffb0,
          transparent: true,
          opacity: 0.65,
          side: THREE.DoubleSide,
          depthWrite: false
        });
        const ring = new THREE.Mesh(new THREE.RingGeometry(0.7, 1, 16), material);
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(effect.x, 4, effect.y);
        return { object: ring, age: 0, ttl: 0.3, baseScale: effect.radius, fade: [material] };
      }
      default:
        return null;
    }
  }

  /* ---------------- Selection and fog ---------------- */

  setSelection(ids: Set<number>): void {
    const existing = new Set(this.selectionRings.keys());
    for (const id of ids) {
      existing.delete(id);
      if (this.selectionRings.has(id)) continue;
      const visual = this.entities.get(id);
      if (!visual?.group) continue;
      const entityRadius = visual.category === "building" ? 60 : 22;
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(entityRadius * 0.85, entityRadius, 24),
        new THREE.MeshBasicMaterial({
          // The ring matches the commander's own colour, which is how you tell
          // two allied armies apart at a glance.
          color: paletteForCommander(visual.spawnSlot, visual.team).glow,
          transparent: true,
          opacity: 0.9,
          side: THREE.DoubleSide,
          depthWrite: false
        })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 2;
      this.selectionLayer.add(ring);
      this.selectionRings.set(id, ring);
    }
    for (const id of existing) {
      const ring = this.selectionRings.get(id);
      if (!ring) continue;
      this.selectionLayer.remove(ring);
      ring.geometry.dispose();
      (ring.material as THREE.Material).dispose();
      this.selectionRings.delete(id);
    }
  }

  private syncSelection(view: MatchView): void {
    for (const [id, ring] of this.selectionRings) {
      const entity = view.entities.get(id);
      if (!entity) {
        ring.visible = false;
        continue;
      }
      ring.visible = true;
      // Air units get their ring at flight height so selecting one reads on the
      // aircraft itself rather than on the ground far below it.
      const air = entity.category === "unit" && unitDefinition(entity.kind).domain === "air";
      ring.position.set(entity.x, air ? AIR_VISUAL_HEIGHT - 8 : 2, entity.y);
      ring.rotation.z = this.elapsed * 0.6;
      const material = ring.material as THREE.MeshBasicMaterial;
      material.opacity = 0.55 + Math.sin(this.elapsed * 4) * 0.2;
    }
    this.syncRangeRings(view);
  }

  /**
   * Selected structures project their working radius — weapon range, missile
   * interception bubble or repair aura — onto the ground so the commander can
   * judge coverage at a glance.
   */
  private syncRangeRings(view: MatchView): void {
    const seen = new Set<number>();
    for (const id of this.selectionRings.keys()) {
      const entity = view.entities.get(id);
      if (!entity || entity.category !== "building") continue;
      const radius = buildingActionRadius(entity);
      if (!radius) continue;
      seen.add(id);

      let entry = this.rangeRings.get(id);
      if (!entry) {
        // Rings belong to the commander, matching their selection ring.
        const color = paletteForCommander(this.commanderSlot(entity, view), entity.team).glow;
        const ring = new THREE.Mesh(
          this.rangeRingGeometry,
          new THREE.MeshBasicMaterial({
            color,
            transparent: true,
            opacity: 0.5,
            side: THREE.DoubleSide,
            depthWrite: false
          })
        );
        const disc = new THREE.Mesh(
          this.rangeDiscGeometry,
          new THREE.MeshBasicMaterial({
            color,
            transparent: true,
            opacity: 0.05,
            side: THREE.DoubleSide,
            depthWrite: false
          })
        );
        ring.rotation.x = -Math.PI / 2;
        disc.rotation.x = -Math.PI / 2;
        ring.renderOrder = 3;
        disc.renderOrder = 2;
        this.selectionLayer.add(disc, ring);
        entry = { ring, disc };
        this.rangeRings.set(id, entry);
      }
      entry.ring.scale.setScalar(radius);
      entry.disc.scale.setScalar(radius);
      entry.ring.position.set(entity.x, 1.8, entity.y);
      entry.disc.position.set(entity.x, 1.7, entity.y);
      (entry.ring.material as THREE.MeshBasicMaterial).opacity = 0.4 + Math.sin(this.elapsed * 3 + id) * 0.12;
    }
    for (const id of [...this.rangeRings.keys()]) {
      if (!seen.has(id)) this.disposeRangeRing(id);
    }
  }

  private disposeRangeRing(id: number): void {
    const entry = this.rangeRings.get(id);
    if (!entry) return;
    this.selectionLayer.remove(entry.ring, entry.disc);
    (entry.ring.material as THREE.Material).dispose();
    (entry.disc.material as THREE.Material).dispose();
    this.rangeRings.delete(id);
  }

  private updateDestinationLines(view: MatchView): void {
    const positions = this.destinationPositions;
    let cursor = 0;
    for (const id of this.selectionRings.keys()) {
      const entity = view.entities.get(id);
      if (!entity || entity.category !== "unit" || entity.team !== view.viewerTeam) continue;
      const points: Vec2[] = [{ x: entity.x, y: entity.y }];
      if (entity.order.targetId !== null) {
        const target = view.entities.get(entity.order.targetId);
        if (target) points.push({ x: target.x, y: target.y });
      } else if (entity.order.goal) {
        points.push(entity.order.goal);
      }
      for (const job of entity.jobQueue) {
        const target = view.entities.get(job.targetId);
        if (target) points.push({ x: target.x, y: target.y });
      }
      if (points.length < 2) continue;
      const visual = this.entities.get(id);
      points[0] = { x: visual?.x ?? entity.x, y: visual?.y ?? entity.y };

      for (let index = 1; index < points.length; index += 1) {
        const from = points[index - 1];
        const to = points[index];
        if (Math.hypot(to.x - from.x, to.y - from.y) < 18) continue;
        if (cursor + 6 > positions.length) break;
        positions[cursor] = from.x;
        positions[cursor + 1] = 7;
        positions[cursor + 2] = from.y;
        positions[cursor + 3] = to.x;
        positions[cursor + 4] = 7;
        positions[cursor + 5] = to.y;
        cursor += 6;
      }
    }
    this.destinationGeometry.setDrawRange(0, cursor / 3);
    (this.destinationGeometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    (this.destinationLines.material as THREE.LineBasicMaterial).opacity = 0.34 + Math.sin(this.elapsed * 5) * 0.08;
  }

  private updateBuilderQueues(view: MatchView): void {
    const signature: string[] = [];
    for (const id of this.selectionRings.keys()) {
      const entity = view.entities.get(id);
      if (!entity || entity.category !== "unit" || entity.team !== view.viewerTeam) continue;
      if (entity.jobQueue.length === 0) continue;
      signature.push(
        `${id}:${entity.jobQueue
          .map((job) => `${job.targetId}${view.entities.has(job.targetId) ? "" : "!"}`)
          .join(",")}`
      );
    }
    const joined = signature.join("|");
    if (joined === this.queueMarkerSignature) {
      for (const marker of this.queueMarkerGroup.children) {
        const target = view.entities.get(marker.userData.targetId as number);
        if (!target) continue;
        if (marker.userData.kind === "ring") {
          marker.position.set(target.x, 3.4, target.y);
        } else {
          const visual = this.entities.get(target.id);
          const height = visual?.height ?? (target.category === "building" ? 74 : 28);
          marker.position.set(target.x, height + 58, target.y);
        }
      }
      this.queueMarkerGroup.visible = this.queueMarkerGroup.children.length > 0;
      return;
    }
    this.queueMarkerSignature = joined;
    this.queueMarkerGroup.clear();

    let shown = 0;
    for (const id of this.selectionRings.keys()) {
      const entity = view.entities.get(id);
      if (!entity || entity.category !== "unit" || entity.team !== view.viewerTeam) continue;
      let index = 0;
      for (const job of entity.jobQueue) {
        const target = view.entities.get(job.targetId);
        if (!target) continue;
        index += 1;
        if (index > 9 || shown >= 192) break;
        shown += 1;

        const radius = target.category === "building" ? Math.max(48, target.radius * 1.1) : Math.max(22, target.radius * 1.4);
        const ring = new THREE.Mesh(this.queueRingGeometry, this.queueRingMaterial);
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(target.x, 3.4, target.y);
        ring.scale.setScalar(radius);
        ring.userData.kind = "ring";
        ring.userData.targetId = target.id;
        this.queueMarkerGroup.add(ring);

        const visual = this.entities.get(target.id);
        const height = visual?.height ?? (target.category === "building" ? 74 : 28);
        const badge = new THREE.Sprite(this.queueBadgeMaterial(index));
        badge.position.set(target.x, height + 58, target.y);
        badge.scale.set(31, 31, 1);
        badge.renderOrder = 8;
        badge.userData.kind = "badge";
        badge.userData.targetId = target.id;
        this.queueMarkerGroup.add(badge);
      }
    }
    this.queueMarkerGroup.visible = this.queueMarkerGroup.children.length > 0;
  }

  private queueBadgeMaterial(index: number): THREE.SpriteMaterial {
    const existing = this.queueBadgeMaterials.get(index);
    if (existing) return existing;
    const texture = this.queueBadgeTexture(index);
    const material = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      depthTest: false,
      depthWrite: false
    });
    this.queueBadgeMaterials.set(index, material);
    return material;
  }

  private queueBadgeTexture(index: number): THREE.CanvasTexture {
    const existing = this.queueBadgeTextures.get(index);
    if (existing) return existing;
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const context = canvas.getContext("2d");
    if (context) {
      context.clearRect(0, 0, 64, 64);
      context.fillStyle = "rgba(7, 9, 10, 0.88)";
      context.beginPath();
      context.arc(32, 32, 25, 0, Math.PI * 2);
      context.fill();
      context.strokeStyle = "rgba(255, 200, 128, 0.92)";
      context.lineWidth = 3;
      context.stroke();
      context.fillStyle = "#ffe7c4";
      context.font = "700 31px 'Inter Variable', 'Segoe UI', sans-serif";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(String(index), 32, 34);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    this.queueBadgeTextures.set(index, texture);
    return texture;
  }

  private syncFog(view: MatchView): void {
    this.fogMesh.visible = view.fogMode !== "none";
    if (view.fogMode === "none") {
      view.fogDirty = false;
      this.fogDirty = false;
      return;
    }
    // Repaint faster while a vision border is dissolving, then settle back to
    // the slow wisp cadence so the fog does not cost framerate at rest.
    const interval = this.fogTransitioning ? 0.034 : FOG_ANIMATION_INTERVAL;
    const animate = this.elapsed - this.fogPaintedAt >= interval;
    if (!view.fogDirty && !this.fogDirty && !animate) return;
    view.fogDirty = false;
    this.fogDirty = false;
    this.fogPaintedAt = this.elapsed;
    const dt = Math.max(0, Math.min(0.25, this.elapsed - this.fogLastSync));
    this.fogLastSync = this.elapsed;
    const context = this.fogCanvas.getContext("2d");
    if (!context) return;
    const width = this.map.width;
    const height = this.map.height;
    const target = new Float32Array(width * height);
    for (let index = 0; index < target.length; index += 1) {
      target[index] = view.visible[index] === 2 ? 0 : view.explored[index] === 1 ? FOG_EXPLORED_ALPHA : FOG_UNSEEN_ALPHA;
    }

    // Ease each tile toward its new fog level rather than snapping the whole
    // border at once. Vision arriving and vision withdrawing both dissolve
    // over roughly half a second, which hides the turn-by-turn grid updates.
    const raw = this.fogAlpha;
    if (!this.fogAlphaReady) {
      raw.set(target);
      this.fogAlphaReady = true;
    } else {
      const ease = 1 - Math.exp(-dt / FOG_ALPHA_TAU);
      let moving = false;
      for (let index = 0; index < raw.length; index += 1) {
        const delta = target[index] - raw[index];
        if (Math.abs(delta) > 0.002) moving = true;
        raw[index] += Math.abs(delta) < 0.001 ? delta : delta * ease;
      }
      this.fogTransitioning = moving;
    }

    // Soften the tile grid with a 5x5 gaussian so vision borders read as a
    // rolling bank rather than a staircase. The canvas is sampled bilinearly
    // at six pixels per tile, so this is enough at the battle camera's zoom.
    const smooth = new Float32Array(width * height);
    const offsets = [-2, -1, 0, 1, 2];
    const weights = [1, 4, 6, 4, 1];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let total = 0;
        let weight = 0;
        for (let oy = 0; oy < offsets.length; oy += 1) {
          const sy = Math.min(height - 1, Math.max(0, y + offsets[oy]));
          for (let ox = 0; ox < offsets.length; ox += 1) {
            const sx = Math.min(width - 1, Math.max(0, x + offsets[ox]));
            const w = weights[ox] * weights[oy];
            total += raw[sy * width + sx] * w;
            weight += w;
          }
        }
        smooth[y * width + x] = total / weight;
      }
    }

    const mapPixelWidth = width * FOG_RESOLUTION;
    const mapPixelHeight = height * FOG_RESOLUTION;
    const sample = (px: number, py: number): number => {
      const fx = Math.min(width - 1, Math.max(0, (px + 0.5) / FOG_RESOLUTION - 0.5));
      const fy = Math.min(height - 1, Math.max(0, (py + 0.5) / FOG_RESOLUTION - 0.5));
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const x1 = Math.min(width - 1, x0 + 1);
      const y1 = Math.min(height - 1, y0 + 1);
      const tx = fx - x0;
      const ty = fy - y0;
      const a = smooth[y0 * width + x0] * (1 - tx) + smooth[y0 * width + x1] * tx;
      const b = smooth[y1 * width + x0] * (1 - tx) + smooth[y1 * width + x1] * tx;
      return a * (1 - ty) + b * ty;
    };

    const image = context.createImageData(this.fogCanvas.width, this.fogCanvas.height);
    const time = this.elapsed;
    for (let py = 0; py < this.fogCanvas.height; py += 1) {
      for (let px = 0; px < this.fogCanvas.width; px += 1) {
        const mapX = px + 0.5 - FOG_SKIRT_TILES * FOG_RESOLUTION;
        const mapY = py + 0.5 - FOG_SKIRT_TILES * FOG_RESOLUTION;
        let alpha: number;
        if (mapX >= 0 && mapY >= 0 && mapX < mapPixelWidth && mapY < mapPixelHeight) {
          alpha = sample(mapX, mapY);
        } else {
          // Outside the playfield, fog rolls in from the last visible edge.
          // It fades toward the same level as the nearest tile instead of
          // starting with a hard rectangle.
          const clampedX = Math.min(mapPixelWidth - 1, Math.max(0, mapX));
          const clampedY = Math.min(mapPixelHeight - 1, Math.max(0, mapY));
          const edgeAlpha = sample(clampedX, clampedY);
          const outsideTiles =
            Math.max(0, -mapX, mapX - mapPixelWidth, -mapY, mapY - mapPixelHeight) / FOG_RESOLUTION;
          const feather = Math.min(1, outsideTiles / 2.2);
          alpha = edgeAlpha + (FOG_UNSEEN_ALPHA - edgeAlpha) * feather;
        }

        // Broad, slow banks instead of per-pixel noise. The base wavelength is
        // over a dozen tiles wide, so the bank reads as volume rather than a
        // grain pattern; it creeps slowly so the fog never looks frozen. The
        // modulation is multiplicative, so tiles the commander can actually
        // see stay perfectly clear.
        const wisp = fbm3(px * 0.0125 + time * 0.035, py * 0.0125 - time * 0.024);
        alpha *= 0.9 + wisp * 0.18;

        const edgePixels = Math.min(px, py, this.fogCanvas.width - 1 - px, this.fogCanvas.height - 1 - py);
        const edgeFade = Math.min(1, edgePixels / (FOG_RESOLUTION * 1.4));
        alpha *= edgeFade * edgeFade;

        // Ordered dithering breaks up banding in the wide, soft gradients
        // without adding the high-frequency speckle of a random grain.
        const dither = (BAYER_4[(py & 3) * 4 + (px & 3)] / 16 - 0.5) / 255;
        const offset = (py * this.fogCanvas.width + px) * 4;
        image.data[offset] = 7;
        image.data[offset + 1] = 10;
        image.data[offset + 2] = 16;
        image.data[offset + 3] = Math.round(Math.max(0, Math.min(0.94, alpha + dither)) * 255);
      }
    }
    context.putImageData(image, 0, 0);
    this.fogTexture.needsUpdate = true;
  }

  render(): void {
    if (this.disposed) return;
    this.renderer.render(this.scene, this.camera);
  }

  /**
   * Drop everything tied to one match without giving up the renderer.
   *
   * The field manual runs several demonstrations over the same terrain. Tearing
   * down and rebuilding a WebGL context between them was the slow part of
   * switching scenario, so this clears the dynamic layers and lets `sync`
   * repopulate them from the next match's first snapshot.
   */
  rebind(): void {
    for (const visual of this.entities.values()) {
      this.entityLayer.remove(visual.group);
      for (const material of visual.buildMaterials) material.dispose();
      disposeGroup(visual.group, false);
    }
    this.entities.clear();
    for (const visual of this.projectiles.values()) {
      this.projectileLayer.remove(visual.mesh);
      disposeGroup(visual.mesh, true);
    }
    this.projectiles.clear();
    for (const visual of this.effectVisuals.values()) disposeGroup(visual.object, true);
    this.effectVisuals.clear();
    for (const wreck of this.wrecks.values()) {
      this.effectLayer.remove(wreck.object);
      disposeGroup(wreck.object, true);
    }
    this.wrecks.clear();
    for (const pulse of this.pulses) {
      this.effectLayer.remove(pulse.group);
      pulse.ringMaterial.dispose();
      pulse.discMaterial.dispose();
      pulse.trailMaterial.dispose();
    }
    this.pulses.length = 0;
    for (const ring of this.selectionRings.values()) {
      this.selectionLayer.remove(ring);
      ring.geometry.dispose();
      (ring.material as THREE.Material).dispose();
    }
    this.selectionRings.clear();
    for (const id of [...this.rangeRings.keys()]) this.disposeRangeRing(id);
    this.queueMarkerGroup.clear();
    this.clearGhostPreview();
    // Fog is recomputed from the next view; drop the eased alpha so a fresh
    // demonstration does not dissolve in from the previous one's vision.
    this.fogAlphaReady = false;
    this.fogDirty = true;
    this.destinationLines.visible = false;
  }

  dispose(): void {
    this.disposed = true;
    this.resizeObserver?.disconnect();
    for (const visual of this.entities.values()) disposeGroup(visual.group, false);
    this.entities.clear();
    for (const visual of this.projectiles.values()) {
      this.projectileLayer.remove(visual.mesh);
      disposeGroup(visual.mesh, true);
    }
    this.projectiles.clear();
    for (const visual of this.effectVisuals.values()) disposeGroup(visual.object, true);
    this.effectVisuals.clear();
    for (const wreck of this.wrecks.values()) {
      this.effectLayer.remove(wreck.object);
      disposeGroup(wreck.object, true);
    }
    this.wrecks.clear();
    for (const pulse of this.pulses) {
      this.effectLayer.remove(pulse.group);
      pulse.ringMaterial.dispose();
      pulse.discMaterial.dispose();
      pulse.trailMaterial.dispose();
    }
    this.pulses.length = 0;
    this.pulseRingGeometry.dispose();
    this.pulseDiscGeometry.dispose();
    for (const ring of this.selectionRings.values()) {
      ring.geometry.dispose();
      (ring.material as THREE.Material).dispose();
    }
    this.selectionRings.clear();
    for (const id of [...this.rangeRings.keys()]) this.disposeRangeRing(id);
    this.rangeRingGeometry.dispose();
    this.rangeDiscGeometry.dispose();
    this.queueMarkerGroup.clear();
    this.queueRingGeometry.dispose();
    this.queueRingMaterial.dispose();
    for (const texture of this.queueBadgeTextures.values()) texture.dispose();
    for (const material of this.queueBadgeMaterials.values()) material.dispose();
    this.queueBadgeTextures.clear();
    this.queueBadgeMaterials.clear();
    this.clearGhostPreview();
    this.destinationGeometry.dispose();
    (this.destinationLines.material as THREE.Material).dispose();
    disposeGroup(this.placementGrid, true);
    this.terrain.dispose();
    this.renderer.dispose();
    // The menu cycles matches in the same tab, so explicitly release the
    // context instead of waiting for GC to reclaim a limited WebGL slot.
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function createPlacementGrid(map: MatchMap): THREE.Group {
  const group = new THREE.Group();
  const width = map.width * map.tileSize;
  const height = map.height * map.tileSize;
  const y = 2.4;
  const points: number[] = [];
  for (let x = 0; x <= map.width; x += 1) {
    const worldX = x * map.tileSize;
    points.push(worldX, y, 0, worldX, y, height);
  }
  for (let z = 0; z <= map.height; z += 1) {
    const worldZ = z * map.tileSize;
    points.push(0, y, worldZ, width, y, worldZ);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
  const lines = new THREE.LineSegments(
    geometry,
    new THREE.LineBasicMaterial({ color: 0xffd7a0, transparent: true, opacity: 0.18, depthWrite: false })
  );
  lines.renderOrder = 2;
  lines.frustumCulled = false;
  group.add(lines);
  return group;
}

function lerpAngle(from: number, to: number, t: number): number {
  let difference = ((to - from + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  if (Math.abs(difference) < 0.0001) return to;
  return from + difference * t;
}

/** The radius a structure actually works in: gun, interceptor or repair aura. */
function buildingActionRadius(entity: BuildingState): number {
  const level = buildingLevel(entity.kind, entity.level);
  return level.weapon?.range ?? level.interceptRadius ?? level.repairAura?.radius ?? 0;
}

function tintGhost(group: THREE.Group, ghost: boolean): void {
  group.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh) return;
    const userData = mesh.userData as { originalMaterial?: THREE.Material | THREE.Material[]; ghostMaterial?: THREE.Material };
    if (ghost) {
      if (!userData.originalMaterial) userData.originalMaterial = mesh.material;
      if (!userData.ghostMaterial) {
        userData.ghostMaterial = new THREE.MeshBasicMaterial({
          color: 0x8899aa,
          transparent: true,
          opacity: 0.34,
          depthWrite: false
        });
      }
      mesh.material = userData.ghostMaterial;
    } else if (userData.originalMaterial) {
      mesh.material = userData.originalMaterial;
    }
  });
}

const BAYER_4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** Smooth three-octave value noise; used only for the drifting fog bank. */
function fbm3(x: number, y: number): number {
  const octave = (x0: number, y0: number): number => {
    const ix = Math.floor(x0);
    const iy = Math.floor(y0);
    const fx = x0 - ix;
    const fy = y0 - iy;
    const u = fx * fx * (3 - 2 * fx);
    const v = fy * fy * (3 - 2 * fy);
    const a = hash2(ix, iy);
    const b = hash2(ix + 1, iy);
    const c = hash2(ix, iy + 1);
    const d = hash2(ix + 1, iy + 1);
    return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
  };
  return (
    octave(x, y) * 0.56 +
    octave(x * 2.03 + 13.1, y * 2.03 + 7.7) * 0.29 +
    octave(x * 4.07 + 5.3, y * 4.07 + 19.4) * 0.15
  );
}

function hash2(x: number, y: number): number {
  let value = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967296;
}

function createBeamMesh(color: number, capacity: number): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(1, 1, 1, 6, 1, true),
    new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.8,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    }),
    capacity
  );
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.count = 0;
  return mesh;
}

/**
 * Explosion timeline: a flash spike, a fireball that billows and cools, soot
 * that catches up from behind, tumbling debris thrown clear, a ground
 * shockwave, and a light that dies within the first half.
 */
function animateBlast(
  blast: NonNullable<EffectVisual["blast"]>,
  visual: EffectVisual,
  t: number
): void {
  const { radius } = blast;

  // Flash: a very short, very hot core spike.
  const flashT = Math.min(1, t / 0.12);
  blast.core.scale.setScalar(radius * (0.2 + flashT * 0.16));
  const coreMaterial = blast.core.material as THREE.MeshBasicMaterial;
  coreMaterial.opacity = (1 - flashT) ** 2 * 0.95;

  // Fireball: expands fast then slows, rising slightly as it cools.
  const ballT = Math.min(1, t / 0.62);
  const ease = 1 - (1 - ballT) ** 2;
  blast.fireball.scale.setScalar(radius * (0.26 + ease * 0.42));
  blast.fireball.position.y = radius * 0.3 + ease * radius * 0.24;
  blast.fireball.rotation.y = ease * 0.8;
  const fireMaterial = blast.fireball.material as THREE.MeshStandardMaterial;
  fireMaterial.opacity = (1 - ballT) ** 1.6;
  // Cooling: hot orange shifts toward a dull red as the fire dies.
  fireMaterial.color.setRGB(1, 0.48 - ballT * 0.28, 0.14 - ballT * 0.1);
  fireMaterial.emissiveIntensity = 1.15 * (1 - ballT) ** 1.2;

  // Soot: lags behind the fire, drifts up and outward, then fades.
  const smokeT = Math.min(1, Math.max(0, (t - 0.06) / 0.9));
  for (const puff of blast.smoke) {
    const travel = puff.userData.travel as { x: number; z: number };
    puff.scale.setScalar(radius * (0.16 + smokeT * 0.42));
    puff.position.x = travel.x * smokeT * radius * 0.55;
    puff.position.z = travel.z * smokeT * radius * 0.55;
    puff.position.y = radius * 0.18 + smokeT * radius * 0.55;
    (puff.material as THREE.MeshStandardMaterial).opacity = Math.min(0.55, (1 - smokeT) * 0.9);
  }

  // Shockwave: a quick, thin ring racing along the ground.
  const ringT = Math.min(1, t / 0.5);
  blast.ring.scale.setScalar(radius * (0.34 + ringT * 1.15));
  (blast.ring.material as THREE.MeshBasicMaterial).opacity = (1 - ringT) ** 2 * 0.9;

  // Debris: ballistic arc with spin, so fragments catch the light as they fall.
  const debrisT = Math.min(1, t / 0.8);
  for (const shard of blast.embers.children) {
    const direction = shard.userData.direction as { x: number; z: number } | undefined;
    const spin = shard.userData.spin as { x: number; z: number } | undefined;
    if (!direction) continue;
    const spread = radius * (0.15 + debrisT * 0.85);
    shard.position.x = direction.x * spread;
    shard.position.z = direction.z * spread;
    shard.position.y = radius * 0.2 + Math.sin(debrisT * Math.PI) * radius * 0.7 - debrisT ** 2 * radius * 0.45;
    if (spin) {
      shard.rotation.x += spin.x * 0.03;
      shard.rotation.z += spin.z * 0.03;
    }
  }
  const debrisMaterial = (visual.fade[3] ?? null) as THREE.MeshStandardMaterial | null;
  if (debrisMaterial) debrisMaterial.opacity = Math.min(1, (1 - debrisT) * 2.2);

  // Light: brightest at impact, gone by the time the smoke is up.
  blast.light.intensity = Math.max(0, (1 - flashT) * 3.2 + (1 - ballT) * 1.6);
}

function createProjectileMesh(projectile: Projectile, ownPalette: TeamPalette, team: TeamId): THREE.Object3D {
  const palette = team === 0 ? TEAM_PALETTES[0] : TEAM_PALETTES[1];
  const color = team === 0 || team === 1 ? palette.glow : ownPalette.glow;
  const material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false });
  switch (projectile.kind) {
    case "flame": {
      // Pressurised fire: a long additive tongue with a hot core. Fast travel
      // plus a high fire rate make consecutive jets overlap into a stream.
      const fire = new THREE.MeshBasicMaterial({
        color: 0xff7a2a,
        transparent: true,
        opacity: 0.72,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      const flame = new THREE.Mesh(new THREE.ConeGeometry(7, 30, 7, 1, true), fire);
      // ConeGeometry points +Y; aim it down +X so the projectile heading lines
      // it up with the direction of travel.
      flame.rotation.z = -Math.PI / 2;
      const tongue = new THREE.Mesh(
        new THREE.ConeGeometry(3.6, 16, 6, 1, true),
        new THREE.MeshBasicMaterial({
          color: 0xfff0b4,
          transparent: true,
          opacity: 0.85,
          blending: THREE.AdditiveBlending,
          depthWrite: false
        })
      );
      tongue.position.x = -6;
      tongue.rotation.z = -Math.PI / 2;
      flame.add(tongue);
      const group = new THREE.Group();
      group.add(flame);
      return group;
    }
    case "bullet": {
      return new THREE.Mesh(new THREE.BoxGeometry(16, 2, 2), material);
    }
    case "shell": {
      const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(1.6, 8, 2, 5), material);
      mesh.rotation.z = Math.PI / 2;
      return mesh;
    }
    case "missile": {
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(1.4, 1.4, 14, 5), material);
      mesh.rotation.z = Math.PI / 2;
      return mesh;
    }
    case "bomb": {
      const mesh = new THREE.Mesh(
        new THREE.SphereGeometry(4, 8, 8),
        new THREE.MeshStandardMaterial({ color: 0x3a3a3a, roughness: 0.8 })
      );
      return mesh;
    }
    default:
      return new THREE.Mesh(new THREE.SphereGeometry(2, 6, 6), material);
  }
}

/**
 * `owned` is false for entity models because their geometry and materials are
 * cached and shared across every instance of that unit type.
 */
function cloneModelMaterials(group: THREE.Object3D): void {
  const cache = new Map<THREE.Material, THREE.Material>();
  const clone = (material: THREE.Material): THREE.Material => {
    const existing = cache.get(material);
    if (existing) return existing;
    const copy = material.clone();
    cache.set(material, copy);
    return copy;
  };
  group.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    const material = child.material;
    child.material = Array.isArray(material) ? material.map(clone) : clone(material);
  });
}

function disposeGroup(object: THREE.Object3D, owned: boolean): void {
  if (!owned) return;
  object.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (!material) return;
    if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
    else material.dispose();
  });
}
