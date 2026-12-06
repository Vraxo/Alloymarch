import { BattleScene } from "../battle/render3d/battleScene";
import { applySnapshot, createView, type MatchView } from "../battle/viewState";
import { createBot, thinkAndEnqueue, type BotController } from "../game/ai";
import { SIM_DT } from "../game/constants";
import { MAP_PRESETS } from "../game/map";
import { createMatch, stepMatch, type Match } from "../game/match";
import { createSnapshot } from "../game/snapshot";
import type { EntityState, Vec2 } from "../game/types";

/**
 * Menu attract mode.
 *
 * The title screen runs a real AI-vs-AI skirmish in the same deterministic
 * simulation and the same Three.js battlefield renderer as a played match.
 * There is no scripted diorama: both commanders build, expand and fight through
 * the normal command queue, while a spectator camera drifts toward the action.
 */

const PREROLL_SECONDS = 45;
const MAX_PREVIEW_MATCH_SECONDS = 210;
const POST_MATCH_SECONDS = 5;
const CAMERA_MARGIN = 460;
const CLOSE_COMBAT_RANGE = 1650;
const CLUSTER_RADIUS = 540;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function webglAvailable(): boolean {
  try {
    const probe = document.createElement("canvas");
    const context = probe.getContext("webgl2");
    if (!context) return false;
    context.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

export class AttractMode {
  private readonly host: HTMLElement;
  private readonly onScene: ((name: string) => void) | undefined;
  private readonly reducedMotion: boolean;
  private readonly cameraPhase = Math.random() * Math.PI * 2;
  private match: Match | null = null;
  private view: MatchView | null = null;
  private scene: BattleScene | null = null;
  private bots: BotController[] = [];
  private camera: Vec2 = { x: 0, y: 0 };
  private accumulator = 0;
  private postMatch = 0;
  private elapsed = 0;
  private frameHandle = 0;
  private lastFrame = 0;
  private disposed = false;

  constructor(host: HTMLElement, onScene?: (name: string) => void) {
    this.host = host;
    this.onScene = onScene;
    this.reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    if (!webglAvailable()) return;
    if (!this.startMatch()) return;

    if (this.reducedMotion) {
      window.addEventListener("resize", this.renderStill);
      return;
    }
    this.lastFrame = performance.now();
    this.frameHandle = requestAnimationFrame(this.frame);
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
        { name: "Crimson", team: 1, isBot: true, difficulty: "hard" }
      ],
      startingCredits: 3200,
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
    this.accumulator = 0;
    this.postMatch = 0;
    this.elapsed = 0;

    // Skip the quiet opening so the menu shows established bases and moving
    // armies rather than two empty spawns.
    this.simulate(PREROLL_SECONDS);
    this.publishState();

    scene.zoomBy(0.9);
    this.camera = this.actionPoint();
    scene.focus(this.camera);
    scene.sync(this.view, 0);
    scene.render();
    this.onScene?.(match.state.map.name);
    return true;
  }

  private simulate(seconds: number): void {
    const match = this.match;
    if (!match) return;
    const steps = Math.max(1, Math.ceil(seconds / SIM_DT));
    for (let step = 0; step < steps; step += 1) {
      if (match.state.phase !== "playing") break;
      for (const bot of this.bots) thinkAndEnqueue(match.state, bot);
      stepMatch(match, SIM_DT);
    }
  }

  private publishState(): void {
    const match = this.match;
    const view = this.view;
    if (!match || !view) return;
    applySnapshot(view, createSnapshot(match.state, null, []));
  }

  private frame = (now: number): void => {
    if (this.disposed) return;
    const dt = this.lastFrame === 0 ? 0.016 : Math.min(0.05, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    this.advance(dt);
    if (this.disposed) return;
    this.frameHandle = requestAnimationFrame(this.frame);
  };

  private advance(dt: number): void {
    const match = this.match;
    const view = this.view;
    const scene = this.scene;
    if (!match || !view || !scene) return;
    this.elapsed += dt;

    if (match.state.phase === "playing" && match.state.time < MAX_PREVIEW_MATCH_SECONDS) {
      this.accumulator = Math.min(this.accumulator + dt, SIM_DT * 6);
      let steps = 0;
      while (
        this.accumulator >= SIM_DT &&
        steps < 6 &&
        match.state.phase === "playing" &&
        match.state.time < MAX_PREVIEW_MATCH_SECONDS
      ) {
        for (const bot of this.bots) thinkAndEnqueue(match.state, bot);
        stepMatch(match, SIM_DT);
        this.accumulator -= SIM_DT;
        steps += 1;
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

  private updateCamera(dt: number, scene: BattleScene): void {
    const match = this.match;
    if (!match) return;
    const focus = this.actionPoint();
    const mapWidth = match.state.map.width * match.state.map.tileSize;
    const mapHeight = match.state.map.height * match.state.map.tileSize;
    const driftX = Math.sin(this.elapsed * 0.085 + this.cameraPhase) * 170;
    const driftY = Math.cos(this.elapsed * 0.063 + this.cameraPhase * 1.4) * 130;
    const targetX = clamp(focus.x + driftX, CAMERA_MARGIN, mapWidth - CAMERA_MARGIN);
    const targetY = clamp(focus.y + driftY, CAMERA_MARGIN, mapHeight - CAMERA_MARGIN);
    const follow = 1 - Math.exp(-dt * 0.95);
    this.camera.x += (targetX - this.camera.x) * follow;
    this.camera.y += (targetY - this.camera.y) * follow;
    scene.focus(this.camera);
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
      return {
        x: blasts.reduce((total, effect) => total + effect.x, 0) / blasts.length,
        y: blasts.reduce((total, effect) => total + effect.y, 0) / blasts.length
      };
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
    let best: EntityState[] = [];
    for (const anchor of units) {
      const group = units.filter((unit) => Math.hypot(unit.x - anchor.x, unit.y - anchor.y) < CLUSTER_RADIUS);
      if (group.length > best.length) best = group;
    }
    return best;
  }

  private renderStill = (): void => {
    if (this.disposed || !this.scene || !this.view) return;
    this.scene.resize();
    this.scene.sync(this.view, 0);
    this.scene.render();
  };
}
