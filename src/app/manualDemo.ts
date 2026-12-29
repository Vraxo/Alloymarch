import { BattleScene } from "../battle/render3d/battleScene";
import { applySnapshot, createView, type MatchView } from "../battle/viewState";
import { buildingDefinition } from "../content/buildings";
import { createSimContext } from "../game/context";
import { SIM_DT } from "../game/constants";
import { StepClock } from "../engine/stepClock";
import { createMatch, stepMatch, type Match } from "../game/match";
import { nearestOpenWorldPoint } from "../game/pathfinding";
import { createSnapshot } from "../game/snapshot";
import { createBuildingEntity, spawnUnit } from "../game/structures";
import {
  TERRAIN_GROUND,
  TERRAIN_POOL,
  type BuildingKind,
  type BuildingState,
  type EntityState,
  type MatchMap,
  type UnitKind,
  type UnitState,
  type Vec2
} from "../game/types";
import { worldToTile } from "../game/map";
import { webglAvailable } from "../battle/quality";

/**
 * Live field-manual demonstrations.
 *
 * Each scenario builds a real match, adds real units and structures through the
 * normal simulation factories, and then runs the same 30 Hz fixed step as a
 * skirmish. The renderer consumes snapshots, so construction beams, repair
 * beams, projectile interception, fog and aircraft behave exactly as they do in
 * a played match rather than being scripted animations.
 */

export type ManualScenario = "objective" | "economy" | "construction" | "repair" | "combat" | "air" | "fog" | "online";

export interface ManualScenarioInfo {
  id: ManualScenario;
  title: string;
  caption: string;
  /** Seconds before the demonstration restarts from its opening beat. */
  loop: number;
}

export const MANUAL_SCENARIOS: ManualScenarioInfo[] = [
  { id: "objective", title: "OBJECTIVE", caption: "Combined arms break an enemy outpost while both command centers stand.", loop: 26 },
  { id: "economy", title: "ECONOMY", caption: "A builder raises an Extractor directly on a resource pool.", loop: 22 },
  { id: "construction", title: "CONSTRUCTION", caption: "Two engineers project build beams onto a Fabricator site.", loop: 22 },
  { id: "repair", title: "FIELD REPAIR", caption: "Green repair beams bring a battered tank back to strength.", loop: 20 },
  { id: "combat", title: "COMBAT", caption: "Tanks, laser tanks and artillery trade fire with a moving line.", loop: 26 },
  { id: "air", title: "AIR", caption: "Gunships and bombers strike an AA battery that shoots back.", loop: 24 },
  { id: "fog", title: "FOG OF WAR", caption: "Vision closes in around the scout; the dark is real fog, not a caption.", loop: 30 },
  { id: "online", title: "ONLINE PLAY", caption: "Both armies obey the same authoritative rules the server enforces.", loop: 18 }
];

/**
 * Per-scenario loop length. Short scenes repeat briskly so a visitor does not
 * sit through a stale one waiting for the beat they want to see; the long ones
 * are the fights that genuinely need the time to develop.
 */
const DEFAULT_DEMO_SECONDS = 22;
/**
 * A manual demonstration is one of several on a page, so it gets a tighter step
 * budget than a played match: enough to stay in real time on a normal machine,
 * never enough to starve the rest of the document.
 */
const DEMO_MAX_STEPS_PER_FRAME = 4;
const DEMO_MAX_BACKLOG_STEPS = 5;
const DEMO_MAP = "dust-basin";
/**
 * Every demonstration uses the same terrain. A fixed seed means switching
 * between scenarios can reuse the rendered scene and its procedural texture
 * instead of tearing down a WebGL context and rebuilding the map.
 */
const DEMO_SEED = 0x5eed_1a11;
const HOSTILE_X = 760;

export interface ManualScenarioSetup {
  match: Match;
  camera: Vec2;
  /**
   * Multiplier on the framed bounds. Most scenes want to fill the stage; the
   * fog scene has to pull back past the vision radius or the fog bank sits
   * outside the frame and the lesson is invisible.
   */
  framePad?: number;
}

/**
 * Builds a scripted but entirely real match for the manual. This is separated
 * from the renderer so the scenarios can be exercised without WebGL.
 */
export function createManualScenario(scenario: ManualScenario): ManualScenarioSetup {
  const match = createMatch({
    seed: DEMO_SEED,
    mapId: DEMO_MAP,
    startingCredits: 7000,
    fogMode: scenario === "fog" ? "los" : "none",
    players: [
      { name: "Vanguard", team: 0, isBot: false },
      { name: "Compact", team: 1, isBot: true, difficulty: "normal" }
    ]
  });
  // Leave the command centers in place; the scripted demonstration units are
  // added through the same factories the simulation uses for production.
  match.state.entities = match.state.entities.filter((entity) => entity.category === "building");
  match.state.counts.entities = match.state.entities.length;
  match.state.events = [];
  match.state.effects = [];
  match.state.projectiles = [];
  if (scenario === "fog") {
    // Friendly buildings would floodlight the whole scene; the demonstration is
    // about what a small patrol can see, so only units stay.
    match.state.entities = [];
    match.state.counts.entities = 0;
  }
  const ctx = createSimContext(match.state, match.nav);
  const map = match.state.map;
  const camera = buildScenario(scenario, ctx, map, map.spawns[0]);
  return { match, camera, framePad: scenario === "fog" ? 2.9 : 1 };
}

function buildScenario(
  scenario: ManualScenario,
  ctx: ReturnType<typeof createSimContext>,
  map: MatchMap,
  base: Vec2
): Vec2 {
  const spot = (offsetX: number, offsetY: number): Vec2 => {
    const point = nearestOpenWorldPoint(ctx.nav, { x: base.x + offsetX, y: base.y + offsetY });
    return point ?? { x: base.x + offsetX, y: base.y + offsetY };
  };

  if (scenario === "economy") {
    // The point of the demo is the *act* of building an extractor on a pool:
    // a paid site, a builder walking to it, then charged build beams. A second
    // extractor already online shows the finished income state next to it.
    const pool = map.pools[0];
    const second = map.pools[Math.min(1, map.pools.length - 1)];
    const finished = addBuilding(ctx, "extractor", 0, second.x, second.y, true);
    const site = addBuilding(ctx, "extractor", 0, pool.x, pool.y, false);
    site.buildProgress = 0.02;
    const poolWorld = { x: (pool.x + 0.5) * map.tileSize, y: (pool.y + 0.5) * map.tileSize };
    const builder = addUnit(ctx, "builder", 0, { x: poolWorld.x + 130, y: poolWorld.y + 90 });
    assignBuild(builder, site);
    // A fabricator nearby completes the income picture without crowding the
    // construction the scenario is actually about.
    const fabricator = addBuildingNear(ctx, "fabricator", 0, spot(330, -240), true);
    void finished;
    return {
      x: (poolWorld.x + fabricator.x) / 2,
      y: (poolWorld.y + fabricator.y) / 2
    };
  }

  if (scenario === "construction") {
    const site = addBuildingNear(ctx, "fabricator", 0, spot(390, -180), false);
    const first = addUnit(ctx, "builder", 0, spot(250, -90));
    const second = addUnit(ctx, "builder", 0, spot(280, 30));
    assignBuild(first, site);
    assignBuild(second, site);
    return { x: site.x, y: site.y };
  }

  if (scenario === "repair") {
    const tank = addUnit(ctx, "heavy-tank", 0, spot(330, -90));
    tank.hp = 44;
    const engineer = addUnit(ctx, "builder", 0, spot(260, -70));
    engineer.order.mode = "repair";
    engineer.order.targetId = tank.id;
    engineer.order.goal = null;
    engineer.order.nextRepathAt = 0;
    return { x: tank.x - 90, y: tank.y - 20 };
  }

  if (scenario === "combat") {
    const friendly = [
      addUnit(ctx, "tank", 0, spot(250, -170)),
      addUnit(ctx, "tank", 0, spot(320, -40)),
      addUnit(ctx, "laser-tank", 0, spot(210, 80)),
      addUnit(ctx, "artillery", 0, spot(150, -20))
    ];
    const enemy = [
      addUnit(ctx, "tank", 1, spot(780, -160)),
      addUnit(ctx, "hover-tank", 1, spot(840, 30)),
      addUnit(ctx, "heavy-tank", 1, spot(770, 140))
    ];
    for (const unit of [...friendly, ...enemy]) {
      unit.order.mode = "attack-move";
      unit.order.goal = unit.team === 0 ? { x: base.x + HOSTILE_X * 0.75, y: base.y } : { x: base.x + 260, y: base.y };
    }
    return { x: base.x + 430, y: base.y };
  }

  if (scenario === "air") {
    // Aircraft on both sides, plus the ground answer: AA batteries on either
    // flank so the demonstration shows flak engaging the same aircraft.
    const friendly = [
      addUnit(ctx, "gunship", 0, spot(250, -140)),
      addUnit(ctx, "interceptor", 0, spot(340, 50)),
      addUnit(ctx, "bomber", 0, spot(200, 160))
    ];
    const enemy = [
      addUnit(ctx, "gunship", 1, spot(800, -130)),
      addUnit(ctx, "interceptor", 1, spot(850, 70)),
      addUnit(ctx, "bomber", 1, spot(760, 180))
    ];
    const aa = [
      addBuildingNear(ctx, "aa-turret", 0, spot(150, -250), true),
      addBuildingNear(ctx, "aa-turret", 1, spot(900, 240), true)
    ];
    for (const unit of [...friendly, ...enemy]) {
      unit.order.mode = "attack-move";
      unit.order.goal = unit.team === 0 ? { x: base.x + 700, y: base.y } : { x: base.x + 200, y: base.y };
    }
    for (const battery of aa) battery.cooldown = 0;
    return { x: base.x + 500, y: base.y + 40 };
  }

  if (scenario === "fog") {
    // A small patrol with narrow vision, walking toward an enemy group that is
    // mostly hidden. The camera stays wide so the fog bank is the subject.
    const scout = addUnit(ctx, "scout", 0, spot(160, 30));
    addUnit(ctx, "tank", 0, spot(230, -70));
    addUnit(ctx, "tank", 0, spot(200, 140));
    scout.order.mode = "attack-move";
    scout.order.goal = { x: base.x + 520, y: base.y + 40 };
    // The enemy group starts outside every friendly vision radius and walks
    // in, so the fog bank visibly retreats as the patrol gains ground.
    const enemy = [
      addUnit(ctx, "tank", 1, spot(1180, -60)),
      addUnit(ctx, "heavy-tank", 1, spot(1240, 120)),
      addUnit(ctx, "hover-tank", 1, spot(1120, 240))
    ];
    for (const unit of enemy) {
      unit.order.mode = "attack-move";
      unit.order.goal = { x: base.x + 300, y: base.y + 40 };
    }
    return { x: base.x + 620, y: base.y + 60 };
  }

  if (scenario === "online") {
    const friendly = [
      addUnit(ctx, "builder", 0, spot(180, -100)),
      addUnit(ctx, "tank", 0, spot(270, -30)),
      addUnit(ctx, "missile-vehicle", 0, spot(230, 90)),
      addUnit(ctx, "heavy-tank", 0, spot(350, -150))
    ];
    const enemy = [
      addUnit(ctx, "tank", 1, spot(780, -100)),
      addUnit(ctx, "combat-engineer", 1, spot(820, 20)),
      addUnit(ctx, "artillery", 1, spot(720, 130)),
      addUnit(ctx, "missile-vehicle", 1, spot(860, 170))
    ];
    for (const unit of [...friendly, ...enemy]) {
      unit.order.mode = "attack-move";
      unit.order.goal = unit.team === 0 ? { x: base.x + 700, y: base.y } : { x: base.x + 220, y: base.y };
    }
    return { x: base.x + 470, y: base.y };
  }

  // Objective: an enemy outpost and a combined-arms group sent to remove it.
  const outpost = addBuildingNear(ctx, "turret", 1, spot(720, -30), true);
  const attackers = [
    addUnit(ctx, "tank", 0, spot(280, -100)),
    addUnit(ctx, "heavy-tank", 0, spot(350, 20)),
    addUnit(ctx, "artillery", 0, spot(210, 70)),
    addUnit(ctx, "combat-engineer", 0, spot(300, 150))
  ];
  for (const unit of attackers) {
    unit.order.mode = "attack-move";
    unit.order.goal = { x: outpost.x, y: outpost.y };
  }
  return { x: base.x + 430, y: base.y };
}

function addUnit(ctx: ReturnType<typeof createSimContext>, kind: UnitKind, ownerId: number, point: Vec2): UnitState {
  return spawnUnit(ctx, ownerId, kind, point.x, point.y);
}

function addBuilding(
  ctx: ReturnType<typeof createSimContext>,
  kind: BuildingKind,
  ownerId: number,
  tileX: number,
  tileY: number,
  built: boolean
): BuildingState {
  const building = createBuildingEntity(ctx.state, ownerId, kind, tileX, tileY);
  building.built = built;
  building.buildProgress = built ? 1 : 0.05;
  if (built) building.hp = building.maxHp;
  ctx.state.entities.push(building);
  ctx.byId.set(building.id, building);
  return building;
}

function addBuildingNear(
  ctx: ReturnType<typeof createSimContext>,
  kind: BuildingKind,
  ownerId: number,
  point: Vec2,
  built: boolean
): BuildingState {
  const def = buildingDefinition(kind);
  const map = ctx.state.map;
  const anchor = worldToTile(map, point.x, point.y);
  for (let radius = 0; radius < 10; radius += 1) {
    for (let dy = -radius; dy <= radius; dy += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
        const tileX = anchor.x + dx;
        const tileY = anchor.y + dy;
        if (!footprintOpen(ctx.state.entities, map, tileX, tileY, def.footprint.w, def.footprint.h)) continue;
        return addBuilding(ctx, kind, ownerId, tileX, tileY, built);
      }
    }
  }
  return addBuilding(ctx, kind, ownerId, anchor.x, anchor.y, built);
}

function footprintOpen(
  entities: EntityState[],
  map: MatchMap,
  tileX: number,
  tileY: number,
  width: number,
  height: number
): boolean {
  if (tileX < 1 || tileY < 1 || tileX + width > map.width - 1 || tileY + height > map.height - 1) return false;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const terrain = map.terrain[(tileY + y) * map.width + tileX + x];
      if (terrain !== TERRAIN_GROUND && terrain !== TERRAIN_POOL) return false;
      const occupied = entities.some(
        (entity) =>
          entity.category === "building" &&
          tileX + x >= worldToTile(map, entity.x - entity.radius, entity.y).x &&
          tileX + x < worldToTile(map, entity.x + entity.radius, entity.y).x &&
          tileY + y >= worldToTile(map, entity.x, entity.y - entity.radius).y &&
          tileY + y < worldToTile(map, entity.x, entity.y + entity.radius).y
      );
      if (occupied) return false;
    }
  }
  return true;
}

function assignBuild(builder: UnitState, building: BuildingState): void {
  builder.order.mode = "build";
  builder.order.targetId = building.id;
  builder.order.goal = { x: building.x, y: building.y };
  builder.order.nextRepathAt = 0;
  builder.path = [];
}


export interface ManualCameraFrame {
  focus: Vec2;
  zoom: number;
}

/**
 * Frame the demonstration itself, not the whole map. Command centres stay out
 * of the bounds so each scenario fills the stage with the units or structures
 * it is actually teaching.
 */
export function manualScenarioCamera(
  match: Match,
  viewHeight: number,
  aspect: number,
  framePad = 1
): ManualCameraFrame | null {
  const actors = match.state.entities.filter(
    (entity) => entity.category === "unit" || (entity.category === "building" && entity.kind !== "command-center")
  );
  if (actors.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const entity of actors) {
    minX = Math.min(minX, entity.x);
    maxX = Math.max(maxX, entity.x);
    minY = Math.min(minY, entity.y);
    maxY = Math.max(maxY, entity.y);
  }
  const spanX = Math.max(180, maxX - minX + 160) * framePad;
  const spanY = Math.max(160, maxY - minY + 120) * framePad;
  const safeAspect = Math.max(0.6, Math.min(3.2, aspect));
  const zoom = Math.max(
    1,
    Math.min(3.6, viewHeight / spanY, (viewHeight * safeAspect) / spanX)
  );
  return {
    focus: { x: (minX + maxX) / 2, y: (minY + maxY) / 2 },
    zoom
  };
}

export class ManualDemo {
  private readonly host: HTMLElement;
  private readonly onScenario: ((scenario: ManualScenarioInfo) => void) | undefined;
  private scene: BattleScene | null = null;
  private match: Match | null = null;
  private view: MatchView | null = null;
  private scenario: ManualScenario = "objective";
  private loopSeconds = DEFAULT_DEMO_SECONDS;
  private frameHandle = 0;
  private elapsed = 0;
  /** Banking and catch-up policy, shared with the other scripted hosts. */
  private readonly clock = new StepClock({
    stepSeconds: SIM_DT,
    maxStepsPerFrame: DEMO_MAX_STEPS_PER_FRAME,
    maxBacklogSteps: DEMO_MAX_BACKLOG_STEPS,
    maxFrameSeconds: 0.05
  });
  private disposed = false;

  constructor(host: HTMLElement, onScenario?: (scenario: ManualScenarioInfo) => void) {
    this.host = host;
    this.onScenario = onScenario;
    this.start("objective");
  }

  get activeScenario(): ManualScenario {
    return this.scenario;
  }

  show(scenario: ManualScenario): void {
    if (this.scenario === scenario && this.scene) {
      // Clicking the active card restarts the demonstration from its opening
      // beat so the commander can watch it again immediately.
      this.start(scenario);
      return;
    }
    this.start(scenario);
  }

  destroy(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameHandle);
    this.scene?.dispose();
    this.scene = null;
    this.match = null;
    this.view = null;
  }

  private start(scenario: ManualScenario): void {
    if (this.disposed || !webglAvailable()) return;
    this.scenario = scenario;
    cancelAnimationFrame(this.frameHandle);

    const { match, camera, framePad } = createManualScenario(scenario);

    // Every demonstration runs on the same terrain, so the scene (and its
    // procedural texture, lights and shadow map) is reused. Only the match and
    // its dynamic objects are replaced.
    let scene = this.scene;
    if (scene) {
      scene.rebind();
      scene.focus(match.state.map.spawns[0]);
    } else {
      try {
        scene = new BattleScene(this.host, match.state.map, 0);
      } catch {
        return;
      }
    }

    const view = createView(match.state.map, 0, 0);
    applySnapshot(view, createSnapshot(match.state, 0, []), []);

    this.match = match;
    this.view = view;
    this.scene = scene;
    this.elapsed = 0;
    this.clock.reset();
    const info = MANUAL_SCENARIOS.find((entry) => entry.id === scenario);
    this.loopSeconds = info?.loop ?? DEFAULT_DEMO_SECONDS;
    this.clock.anchor(performance.now());
    const hostRect = this.host.getBoundingClientRect();
    const framing = manualScenarioCamera(
      match,
      scene.viewHeight,
      hostRect.width / Math.max(1, hostRect.height),
      framePad
    );
    scene.zoomBy((framing?.zoom ?? 1.35) / scene.zoom, 3.6);
    scene.focus(framing?.focus ?? camera);
    scene.sync(view, 0);
    scene.render();
    this.onScenario?.(MANUAL_SCENARIOS.find((entry) => entry.id === scenario) ?? MANUAL_SCENARIOS[0]);
    this.frameHandle = requestAnimationFrame(this.frame);
  }

  private frame = (now: number): void => {
    if (this.disposed || !this.match || !this.scene || !this.view) return;
    const dt = this.clock.tick(now);
    this.elapsed += dt;
    this.clock.add(dt);
    // A scenario that ends early (one side wiped) simply stops paying out the
    // bank; the restart below clears it.
    const steps = this.match.state.phase === "playing" ? this.clock.drain() : 0;
    for (let index = 0; index < steps; index += 1) stepMatch(this.match, SIM_DT);
    if (steps > 0) {
      applySnapshot(this.view, createSnapshot(this.match.state, 0, []), []);
      this.match.state.events = [];
    }
    this.scene.sync(this.view, dt);
    this.scene.render();
    if (this.elapsed >= this.loopSeconds || this.match.state.phase !== "playing") {
      this.start(this.scenario);
      return;
    }
    this.frameHandle = requestAnimationFrame(this.frame);
  };
}
