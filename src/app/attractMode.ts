import { BattleScene } from "../battle/render3d/battleScene";
import { applySnapshot, createView, type MatchView } from "../battle/viewState";
import { createBot, thinkAndEnqueue, type BotController } from "../game/ai";
import { SIM_DT } from "../game/constants";
import { StepClock } from "../engine/stepClock";
import { MAP_PRESETS } from "../game/map";
import { createMatch, stepMatch, type Match } from "../game/match";
import { createSnapshot } from "../game/snapshot";
import type { EntityState, Vec2 } from "../game/types";
import {
  clampSpectatorFocus,
  fitSpectatorZoom,
  spectatorBounds,
  stepSpectatorCamera,
  type SpectatorViewport
} from "./spectatorCamera";
import { createSimContext } from "../game/context";
import { nearestOpenWorldPoint } from "../game/pathfinding";
import { spawnUnit } from "../game/structures";
import { webglAvailable } from "../battle/quality";

/**
 * Menu attract mode.
 *
 * The title screen runs a real AI-vs-AI skirmish in the same deterministic
 * simulation and the same Three.js battlefield renderer as a played match.
 * There is no scripted diorama: both commanders build, expand and fight through
 * the normal command queue, while a spectator camera glides between engagements.
 */

const PREROLL_SECONDS = 52;
/** Steps simulated synchronously before the first attract frame is drawn. */
const WARMUP_STEPS = 240;
/** Steps per idle frame while the rest of the warm-up catches up. */
const WARMUP_SLICE = 90;
/**
 * Most live steps one frame may run, and the most debt it may carry.
 *
 * The backdrop is decorative: it must never cost a menu its frame budget, so a
 * frame that falls behind drops simulation rather than compounding the debt.
 */
const MAX_STEPS_PER_FRAME = 6;
const MAX_PREVIEW_MATCH_SECONDS = 300;
const POST_MATCH_SECONDS = 5;
const ATTRACT_ZOOM = 0.64;
/** Continuous establishing drift, independent of the action cut. */
const DRIFT_SPEED = 115;
/** How often the spectator chooses a new area to watch. */
const FOCUS_INTERVAL = 8;
/** Keep short refinements from feeling twitchy. */
const FOCUS_BLEND = 0.35;
const RETARGET_DISTANCE = 900;
const EDGE_MARGIN = 32;
const CLOSE_COMBAT_RANGE = 1650;
const CLUSTER_RADIUS = 540;
const BLAST_CLUSTER_RADIUS = 620;

export class AttractMode {
  private host: HTMLElement;
  private readonly onScene: ((name: string) => void) | undefined;
  private readonly reducedMotion: boolean;
  private match: Match | null = null;
  private view: MatchView | null = null;
  private scene: BattleScene | null = null;
  private bots: BotController[] = [];
  private camera: Vec2 = { x: 0, y: 0 };
  /** Where the camera is heading; sampled so it never chases every stray shot. */
  private focus: Vec2 = { x: 0, y: 0 };
  /** DVD-style establishing drift across the whole battlefield. */
  private drift: Vec2 = { x: 0, y: 0 };
  private driftDirection: Vec2 = { x: 1, y: 0 };
  private nextFocusAt = 0;
  /** Banking and catch-up policy for the preview match. See `StepClock`. */
  private readonly clock = new StepClock({
    stepSeconds: SIM_DT,
    maxStepsPerFrame: MAX_STEPS_PER_FRAME,
    maxBacklogSteps: MAX_STEPS_PER_FRAME,
    maxFrameSeconds: 0.05
  });
  private postMatch = 0;
  private elapsed = 0;
  /** Deferred attract warm-up steps, drained a slice per frame. */
  private pendingSteps = 0;
  private frameHandle = 0;
  private disposed = false;

  constructor(host: HTMLElement, onScene?: (name: string) => void) {
    this.host = host;
    this.onScene = onScene;
    this.reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    if (!webglAvailable()) return;
    if (!this.startMatch()) return;

    // Reduced-motion users still get a live battlefield, but the establishing
    // drift runs at a much lower speed instead of freezing the camera.
    window.addEventListener("resize", this.renderStill);
    this.clock.anchor(performance.now());
    this.frameHandle = requestAnimationFrame(this.frame);
  }

  /** True once a scene exists, i.e. the expensive part has already been paid. */
  get ready(): boolean {
    return this.scene !== null;
  }

  /**
   * Move the existing canvas into another host element. Screens are rebuilt on
   * every navigation, so the backdrop is re-parented rather than rebuilt.
   */
  setHost(host: HTMLElement): void {
    if (this.host === host) return;
    this.host = host;
    const canvas = this.scene?.renderer.domElement;
    if (canvas && canvas.parentElement !== host) host.appendChild(canvas);
    // The scene must adopt the new host so its ResizeObserver follows the canvas
    // instead of watching the element that was just detached.
    if (this.scene) this.scene.setHost(host);
  }

  /** Pause the frame loop and simulation without giving up the scene. */
  suspend(): void {
    if (!this.frameHandle) return;
    cancelAnimationFrame(this.frameHandle);
    this.frameHandle = 0;
    // Catch up rather than jumping the camera when frames resume.
    this.clock.anchor(performance.now());
  }

  resume(): void {
    if (this.disposed || !this.scene || this.frameHandle) return;
    this.clock.anchor(performance.now());
    this.frameHandle = requestAnimationFrame(this.frame);
  }

  /** Hook for the session: the scene is only rendered while a screen shows it. */
  setHostActive(active: boolean): void {
    if (active) this.resume();
    else this.suspend();
  }

  destroy(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameHandle);
    window.removeEventListener("resize", this.renderStill);
    this.scene?.dispose();
    this.scene = null;
    this.match = null;
    this.view = null;
    this.bots = [];
  }

  private startMatch(): boolean {
    if (this.disposed) return false;
    this.scene?.dispose();
    this.scene = null;
    this.match = null;
    this.view = null;

    const preset = MAP_PRESETS[Math.floor(Math.random() * MAP_PRESETS.length)];
    const match = createMatch({
      seed: (Math.random() * 0xffffffff) >>> 0,
      mapId: preset?.id,
      players: [
        { name: "Vanguard", team: 0, isBot: true, difficulty: "hard" },
        { name: "Ember", team: 1, isBot: true, difficulty: "hard" }
      ],
      startingCredits: 6500,
      fogMode: "none"
    });

    let scene: BattleScene;
    try {
      scene = new BattleScene(this.host, match.state.map, 0);
    } catch {
      return false;
    }

    this.match = match;
    this.view = createView(match.state.map, 0, 0);
    this.scene = scene;
    this.bots = [createBot(0, "hard"), createBot(1, "hard")];
    this.clock.reset();
    this.postMatch = 0;
    this.elapsed = 0;
    this.nextFocusAt = FOCUS_INTERVAL * 0.75;

    // Skip the quiet opening so the menu shows established bases and moving
    // armies rather than two empty spawns.
    this.simulate(PREROLL_SECONDS);
    this.reinforce();
    this.publishState();

    const fitZoom = fitSpectatorZoom(this.spectatorViewport(scene, ATTRACT_ZOOM), ATTRACT_ZOOM);
    scene.zoomBy(fitZoom / scene.zoom);
    const opening = this.clampToMap(this.actionPoint(), scene);
    this.camera = { ...opening };
    this.focus = { ...opening };
    this.drift = { ...opening };
    const angle = Math.random() * Math.PI * 2;
    this.driftDirection = { x: Math.cos(angle), y: Math.sin(angle) };
    scene.focus(this.camera);
    scene.sync(this.view, 0);
    scene.render();
    this.onScene?.(match.state.map.name);
    return true;
  }

  /**
   * Seed the preview with a crowded battlefield. The AI still owns every
   * decision; these are ordinary simulated units with ordinary orders, not
   * decorative props.
   */
  private reinforce(): void {
    const match = this.match;
    if (!match) return;
    const ctx = createSimContext(match.state, match.nav);
    const map = match.state.map;
    for (const team of [0, 1] as const) {
      const spawn = map.spawns[team];
      const enemy = map.spawns[team === 0 ? 1 : 0];
      const kinds = ["tank", "hover-tank", "heavy-tank", "laser-tank", "artillery", "gunship", "interceptor"] as const;
      for (let index = 0; index < 14; index += 1) {
        const angle = (index / 14) * Math.PI * 2 + team * 0.4;
        const radius = 320 + (index % 5) * 110;
        const point = nearestOpenWorldPoint(ctx.nav, {
          x: spawn.x + Math.cos(angle) * radius,
          y: spawn.y + Math.sin(angle) * radius
        });
        if (!point) continue;
        const kind = kinds[index % kinds.length];
        const unit = spawnUnit(ctx, team, kind, point.x, point.y);
        unit.order.mode = "attack-move";
        unit.order.goal = { x: enemy.x, y: enemy.y };
        unit.order.nextRepathAt = 0;
      }
    }
  }

  /**
   * Fast-forward the attract match. This runs on the main thread, so the work
   * is chunked: the first slice happens immediately (the caller only needs a
   * populated battlefield) and the rest continues on idle frames. Returning to
   * the menu therefore no longer blocks for seconds while 52 s of simulation
   * are computed in one go.
   */
  private simulate(seconds: number): void {
    const match = this.match;
    if (!match) return;
    const total = Math.max(1, Math.ceil(seconds / SIM_DT));
    this.runSteps(Math.min(total, WARMUP_STEPS));
    this.pendingSteps = Math.max(0, total - WARMUP_STEPS);
  }

  private runSteps(count: number): void {
    const match = this.match;
    if (!match) return;
    for (let step = 0; step < count; step += 1) {
      if (match.state.phase !== "playing") break;
      for (const bot of this.bots) thinkAndEnqueue(match.state, bot);
      stepMatch(match, SIM_DT);
    }
  }

  /** Continue the deferred warm-up in small slices between frames. */
  private drainWarmup(): void {
    if (this.pendingSteps <= 0) return;
    this.runSteps(Math.min(this.pendingSteps, WARMUP_SLICE));
    this.pendingSteps -= Math.min(this.pendingSteps, WARMUP_SLICE);
    if (this.pendingSteps <= 0) this.publishState();
  }

  private publishState(): void {
    const match = this.match;
    const view = this.view;
    if (!match || !view) return;
    applySnapshot(view, createSnapshot(match.state, null, []));
  }

  private frame = (now: number): void => {
    if (this.disposed) return;
    const dt = this.clock.tick(now);
    this.advance(dt);
    if (this.disposed) return;
    this.frameHandle = requestAnimationFrame(this.frame);
  };

  private advance(dt: number): void {
    const match = this.match;
    const view = this.view;
    const scene = this.scene;
    if (!match || !view || !scene) return;
    // A lost context cannot be drawn to, and every render call would throw.
    // Stop scheduling frames instead of spinning on a dead renderer.
    if (scene.isContextLost) {
      this.suspend();
      return;
    }
    this.elapsed += dt;
    // The deferred warm-up finishes here, one slice per frame.
    if (this.pendingSteps > 0) {
      this.drainWarmup();
      scene.sync(view, dt);
      scene.render();
      return;
    }

    if (match.state.phase === "playing" && match.state.time < MAX_PREVIEW_MATCH_SECONDS) {
      this.clock.add(dt);
      const steps = this.clock.drain();
      for (let index = 0; index < steps; index += 1) {
        // The preview is a loop, not a match: it stops at the time limit or as
        // soon as one side is eliminated, and the leftover bank is discarded.
        if (match.state.phase !== "playing" || match.state.time >= MAX_PREVIEW_MATCH_SECONDS) break;
        for (const bot of this.bots) thinkAndEnqueue(match.state, bot);
        stepMatch(match, SIM_DT);
      }
      if (steps > 0) this.publishState();
    } else {
      this.postMatch += dt;
      if (this.postMatch >= POST_MATCH_SECONDS) {
        if (!this.startMatch()) this.disposed = true;
        return;
      }
    }

    this.updateCamera(dt, scene);
    scene.sync(view, dt);
    scene.render();
  }

  /**
   * Spectator framing. The old version offset a continuously-moving focus by
   * two sine waves, which made the camera wander through fights and off the
   * terrain. Here the focus is sampled on a slow cadence, then the camera
   * glides toward it at a bounded speed. The target is clamped against the
   * camera's real world-space footprint, so the black void around the map can
   * never enter the frame.
   */
  private updateCamera(dt: number, scene: BattleScene): void {
    if (!this.match) return;

    if (this.elapsed >= this.nextFocusAt) {
      const candidate = this.clampToMap(this.actionPoint(), scene);
      const distance = Math.hypot(candidate.x - this.focus.x, candidate.y - this.focus.y);
      if (distance > RETARGET_DISTANCE) {
        this.focus = { ...candidate };
      } else {
        this.focus.x += (candidate.x - this.focus.x) * FOCUS_BLEND;
        this.focus.y += (candidate.y - this.focus.y) * FOCUS_BLEND;
      }
      this.nextFocusAt = this.elapsed + FOCUS_INTERVAL;
    }

    // The camera never sits still: a slow establishing drift crosses the map
    // and bounces off the same clamped bounds as the action framing. The
    // sampled action point pulls the framing toward the current engagement.
    const viewport = this.spectatorViewport(scene, scene.zoom);
    const bounds = spectatorBounds(viewport);
    const driftSpeed = DRIFT_SPEED * (this.reducedMotion ? 0.32 : 1);
    this.drift.x += this.driftDirection.x * driftSpeed * dt;
    this.drift.y += this.driftDirection.y * driftSpeed * dt;
    if (this.drift.x <= bounds.minX) {
      this.drift.x = bounds.minX;
      this.driftDirection.x = Math.abs(this.driftDirection.x);
    } else if (this.drift.x >= bounds.maxX) {
      this.drift.x = bounds.maxX;
      this.driftDirection.x = -Math.abs(this.driftDirection.x);
    }
    if (this.drift.y <= bounds.minY) {
      this.drift.y = bounds.minY;
      this.driftDirection.y = Math.abs(this.driftDirection.y);
    } else if (this.drift.y >= bounds.maxY) {
      this.drift.y = bounds.maxY;
      this.driftDirection.y = -Math.abs(this.driftDirection.y);
    }

    const target = this.clampToMap(
      {
        x: this.drift.x * 0.72 + this.focus.x * 0.28,
        y: this.drift.y * 0.72 + this.focus.y * 0.28
      },
      scene
    );
    this.camera = stepSpectatorCamera(this.camera, target, dt);
    this.camera = this.clampToMap(this.camera, scene);
    scene.focus(this.camera);
  }

  /**
   * Clamps a camera focus to the part of the map that keeps the whole
   * viewport over terrain. Uses the same ground pitch scale as the renderer so
   * the vertical footprint is exact rather than a guessed margin.
   */
  private clampToMap(point: Vec2, scene: BattleScene): Vec2 {
    return clampSpectatorFocus(point, this.spectatorViewport(scene, scene.zoom));
  }

  private spectatorViewport(scene: BattleScene, zoom: number): SpectatorViewport {
    const map = this.match?.state.map;
    return {
      worldWidth: (map?.width ?? 56) * (map?.tileSize ?? 64),
      worldHeight: (map?.height ?? 44) * (map?.tileSize ?? 64),
      viewportWidth: this.host.clientWidth || 1280,
      viewportHeight: this.host.clientHeight || 720,
      viewHeight: scene.viewHeight,
      zoom,
      margin: EDGE_MARGIN
    };
  }

  private actionPoint(): Vec2 {
    const match = this.match;
    const view = this.view;
    if (!match || !view) return { x: 0, y: 0 };
    const mapWidth = match.state.map.width * match.state.map.tileSize;
    const mapHeight = match.state.map.height * match.state.map.tileSize;
    const fallback = { x: mapWidth / 2, y: mapHeight / 2 };

    const blasts = view.effects.filter((effect) =>
      ["explosion", "impact", "beam", "intercept", "death"].includes(effect.kind)
    );
    if (blasts.length > 0) {
      // Average the busiest firefight rather than the midpoint of every
      // unrelated skirmish on the map.
      const cluster = this.densestPoints(blasts, BLAST_CLUSTER_RADIUS);
      if (cluster.length > 0) {
        return {
          x: cluster.reduce((total, effect) => total + effect.x, 0) / cluster.length,
          y: cluster.reduce((total, effect) => total + effect.y, 0) / cluster.length
        };
      }
    }

    const units = [...view.entities.values()].filter((entity) => entity.category === "unit");
    if (units.length === 0) {
      return fallback;
    }

    const closestPair = this.closestEngagement(units);
    if (closestPair && closestPair.distance < CLOSE_COMBAT_RANGE) {
      return {
        x: (closestPair.a.x + closestPair.b.x) / 2,
        y: (closestPair.a.y + closestPair.b.y) / 2
      };
    }

    const cluster = this.densestCluster(units);
    if (cluster.length > 0) {
      return {
        x: cluster.reduce((total, unit) => total + unit.x, 0) / cluster.length,
        y: cluster.reduce((total, unit) => total + unit.y, 0) / cluster.length
      };
    }
    return fallback;
  }

  private closestEngagement(units: EntityState[]): { a: EntityState; b: EntityState; distance: number } | null {
    let best: { a: EntityState; b: EntityState; distance: number } | null = null;
    for (const a of units) {
      for (const b of units) {
        if (a.team === b.team) continue;
        const distance = Math.hypot(a.x - b.x, a.y - b.y);
        if (!best || distance < best.distance) best = { a, b, distance };
      }
    }
    return best;
  }

  private densestCluster(units: EntityState[]): EntityState[] {
    return this.densestPoints(units, CLUSTER_RADIUS);
  }

  private densestPoints<T extends Vec2>(points: T[], radius: number): T[] {
    let best: T[] = [];
    for (const anchor of points) {
      const group = points.filter((point) => Math.hypot(point.x - anchor.x, point.y - anchor.y) < radius);
      if (group.length > best.length) best = group;
    }
    return best;
  }

  private renderStill = (): void => {
    if (this.disposed || !this.scene || !this.view) return;
    this.scene.resize();
    const framing = this.clampToMap(this.focus, this.scene);
    this.focus = framing;
    this.camera = { ...framing };
    this.scene.focus(this.camera);
    this.scene.sync(this.view, 0);
    this.scene.render();
  };
}
