import { createMap, MAP_PRESETS } from "../game/map";
import {
  TERRAIN_GROUND,
  TERRAIN_LAVA,
  TERRAIN_POOL,
  TERRAIN_ROCK,
  TERRAIN_WATER,
  type MatchMap,
  type TeamId,
  type UnitKind,
  type Vec2
} from "../game/types";

/**
 * Menu attract mode.
 *
 * A lightweight 2D battle diorama drawn behind the title screen: real generated
 * skirmish terrain, slow camera drift, moving armour, tracers and explosions.
 * It is intentionally independent of the battle renderer so the menu opens
 * instantly and never allocates WebGL resources.
 */

interface UnitStyle {
  length: number;
  width: number;
  turret: number;
  barrel: number;
}

const UNIT_STYLE: Partial<Record<UnitKind, UnitStyle>> = {
  scout: { length: 24, width: 16, turret: 5, barrel: 12 },
  tank: { length: 32, width: 22, turret: 8, barrel: 23 },
  "hover-tank": { length: 34, width: 22, turret: 8, barrel: 22 },
  artillery: { length: 36, width: 22, turret: 7, barrel: 28 },
  "heavy-tank": { length: 42, width: 28, turret: 11, barrel: 27 },
  "laser-tank": { length: 34, width: 23, turret: 9, barrel: 20 }
};

const UNIT_KINDS: UnitKind[] = ["tank", "tank", "heavy-tank", "scout", "artillery", "hover-tank", "laser-tank"];

const TEAM_COLORS = {
  0: { body: "#a94827", light: "#e8793c", dark: "#4d2012", glow: "#ffad6a" },
  1: { body: "#416783", light: "#7fb5db", dark: "#1c2f3f", glow: "#9bdcff" }
} as const;

interface AttractUnit {
  id: number;
  team: TeamId;
  kind: UnitKind;
  x: number;
  y: number;
  angle: number;
  turret: number;
  speed: number;
  hp: number;
  maxHp: number;
  cooldown: number;
  flash: number;
  dead: boolean;
  respawnAt: number;
  wobble: number;
}

interface AttractStructure {
  id: number;
  team: TeamId;
  kind: "command-center" | "land-factory" | "turret";
  x: number;
  y: number;
  angle: number;
  cooldown: number;
  flash: number;
}

interface AttractEffect {
  kind: "tracer" | "blast";
  team: TeamId;
  x: number;
  y: number;
  toX?: number;
  toY?: number;
  age: number;
  ttl: number;
  size: number;
}

interface AttractScene {
  map: MatchMap;
  units: AttractUnit[];
  structures: AttractStructure[];
  effects: AttractEffect[];
  time: number;
  duration: number;
  camera: Vec2;
  cameraPhase: number;
  seed: number;
}

interface DustMote {
  x: number;
  y: number;
  size: number;
  drift: number;
  alpha: number;
}

const VERTICAL_SQUASH = 0.72;
const MAX_EFFECTS = 90;

function hash(x: number, y: number, seed: number): number {
  const value = Math.sin(x * 127.1 + y * 311.7 + seed * 0.097) * 43758.5453;
  return value - Math.floor(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function lerpAngle(from: number, to: number, amount: number): number {
  let delta = ((to - from + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  if (delta < -Math.PI) delta += Math.PI * 2;
  return from + delta * amount;
}

function roundedRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + r, y);
  context.lineTo(x + width - r, y);
  context.quadraticCurveTo(x + width, y, x + width, y + r);
  context.lineTo(x + width, y + height - r);
  context.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  context.lineTo(x + r, y + height);
  context.quadraticCurveTo(x, y + height, x, y + height - r);
  context.lineTo(x, y + r);
  context.quadraticCurveTo(x, y, x + r, y);
  context.closePath();
}

export class AttractMode {
  private readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D | null;
  private readonly onScene: ((name: string) => void) | undefined;
  private readonly reducedMotion: boolean;
  private readonly dust: DustMote[] = [];
  private scene: AttractScene | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private frameHandle = 0;
  private width = 1;
  private height = 1;
  private dpr = 1;
  private lastFrame = 0;
  private fade = 0;
  private shake = 0;
  private disposed = false;

  constructor(canvas: HTMLCanvasElement, onScene?: (name: string) => void) {
    this.canvas = canvas;
    this.onScene = onScene;
    this.context = canvas.getContext("2d");
    this.reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

    if (!this.context) return;
    canvas.setAttribute("aria-hidden", "true");
    for (let index = 0; index < 34; index += 1) {
      this.dust.push({
        x: Math.random(),
        y: Math.random(),
        size: 0.6 + Math.random() * 1.8,
        drift: 0.006 + Math.random() * 0.02,
        alpha: 0.04 + Math.random() * 0.12
      });
    }

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(canvas);
    }
    window.addEventListener("resize", this.resize);
    this.resize();
    this.newScene();
    if (this.reducedMotion) this.render(0);
    else this.frameHandle = requestAnimationFrame(this.frame);
  }

  destroy(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameHandle);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    window.removeEventListener("resize", this.resize);
    this.scene = null;
  }

  private resize = (): void => {
    if (this.disposed) return;
    const rect = this.canvas.getBoundingClientRect();
    const width = rect.width > 0 ? rect.width : window.innerWidth || 1;
    const height = rect.height > 0 ? rect.height : window.innerHeight || 1;
    this.width = width;
    this.height = height;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.max(1, Math.floor(width * this.dpr));
    this.canvas.height = Math.max(1, Math.floor(height * this.dpr));
    if (this.reducedMotion) this.render(0);
  };

  private frame = (now: number): void => {
    if (this.disposed) return;
    const dt = this.lastFrame === 0 ? 0.016 : Math.min(0.05, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    this.update(dt);
    this.render(now / 1000);
    this.frameHandle = requestAnimationFrame(this.frame);
  };

  private newScene(): void {
    const preset = MAP_PRESETS[Math.floor(Math.random() * MAP_PRESETS.length)];
    const seed = (Math.random() * 0xffffffff) >>> 0;
    const map = createMap(seed, preset.id);
    const units: AttractUnit[] = [];
    const structures: AttractStructure[] = [];
    let id = 1;

    for (const team of [0, 1] as TeamId[]) {
      const spawn = map.spawns[team];
      const toward = spawn.x < map.width * map.tileSize * 0.5 ? 1 : -1;
      structures.push(
        { id: id++, team, kind: "command-center", x: spawn.x, y: spawn.y, angle: 0, cooldown: 0, flash: 0 },
        {
          id: id++,
          team,
          kind: "land-factory",
          x: spawn.x + toward * 150,
          y: spawn.y - 100,
          angle: toward > 0 ? 0 : Math.PI,
          cooldown: 0,
          flash: 0
        },
        {
          id: id++,
          team,
          kind: "turret",
          x: spawn.x + toward * 240,
          y: spawn.y + (team === 0 ? -140 : 140),
          angle: 0,
          cooldown: 1 + Math.random(),
          flash: 0
        }
      );

      for (let index = 0; index < 9; index += 1) {
        const angle = Math.random() * Math.PI * 2;
        const distance = 90 + Math.random() * 380;
        const kind = UNIT_KINDS[Math.floor(Math.random() * UNIT_KINDS.length)];
        units.push({
          id: id++,
          team,
          kind,
          x: clamp(spawn.x + Math.cos(angle) * distance, 180, map.width * map.tileSize - 180),
          y: clamp(spawn.y + Math.sin(angle) * distance, 180, map.height * map.tileSize - 180),
          angle,
          turret: angle,
          speed: 24 + Math.random() * 22,
          hp: 80 + Math.random() * 80,
          maxHp: 160,
          cooldown: Math.random() * 1.5,
          flash: 0,
          dead: false,
          respawnAt: 0,
          wobble: Math.random() * Math.PI * 2
        });
      }
    }

    this.scene = {
      map,
      units,
      structures,
      effects: [],
      time: 0,
      duration: 30 + Math.random() * 12,
      camera: { x: map.width * map.tileSize * 0.5, y: map.height * map.tileSize * 0.5 },
      cameraPhase: Math.random() * Math.PI * 2,
      seed
    };
    this.fade = 0;
    this.shake = 0;
    this.onScene?.(map.name);
  }

  private update(dt: number): void {
    const scene = this.scene;
    if (!scene) return;
    scene.time += dt;
    if (scene.time >= scene.duration) this.newScene();
    const activeScene = this.scene;
    if (!activeScene) return;

    this.shake = Math.max(0, this.shake - dt * 11);
    this.updateUnits(activeScene, dt);
    this.updateStructures(activeScene, dt);

    for (const effect of activeScene.effects) effect.age += dt;
    activeScene.effects = activeScene.effects.filter((effect) => effect.age < effect.ttl);
    if (activeScene.effects.length > MAX_EFFECTS) {
      activeScene.effects.splice(0, activeScene.effects.length - MAX_EFFECTS);
    }

    for (const mote of this.dust) {
      mote.y -= dt * mote.drift;
      if (mote.y < -0.02) {
        mote.y = 1.02;
        mote.x = Math.random();
      }
    }

    const alive = activeScene.units.filter((unit) => !unit.dead);
    let focusX = activeScene.map.width * activeScene.map.tileSize * 0.5;
    let focusY = activeScene.map.height * activeScene.map.tileSize * 0.5;
    if (alive.length > 0) {
      focusX = alive.reduce((total, unit) => total + unit.x, 0) / alive.length;
      focusY = alive.reduce((total, unit) => total + unit.y, 0) / alive.length;
    }
    const mapW = activeScene.map.width * activeScene.map.tileSize;
    const mapH = activeScene.map.height * activeScene.map.tileSize;
    const driftX = Math.sin(activeScene.time * 0.085 + activeScene.cameraPhase) * mapW * 0.11;
    const driftY = Math.cos(activeScene.time * 0.067 + activeScene.cameraPhase * 1.7) * mapH * 0.1;
    const targetX = clamp(focusX + driftX, 500, mapW - 500);
    const targetY = clamp(focusY + driftY, 420, mapH - 420);
    const follow = 1 - Math.exp(-dt * 0.7);
    activeScene.camera.x += (targetX - activeScene.camera.x) * follow;
    activeScene.camera.y += (targetY - activeScene.camera.y) * follow;

    const fadeIn = clamp(activeScene.time / 1.4, 0, 1);
    const fadeOut = clamp((activeScene.duration - activeScene.time) / 1.7, 0, 1);
    this.fade = Math.min(fadeIn, fadeOut);
  }

  private updateUnits(scene: AttractScene, dt: number): void {
    for (const unit of scene.units) {
      if (unit.dead) {
        if (scene.time >= unit.respawnAt) this.respawn(unit, scene);
        continue;
      }
      unit.cooldown -= dt;
      unit.flash = Math.max(0, unit.flash - dt);
      const enemy = this.nearestEnemy(scene, unit);
      if (enemy) {
        const dx = enemy.x - unit.x;
        const dy = enemy.y - unit.y;
        const distance = Math.hypot(dx, dy);
        const aim = Math.atan2(dy, dx);
        unit.angle = lerpAngle(unit.angle, aim, 1 - Math.exp(-dt * 2.2));
        unit.turret = lerpAngle(unit.turret, aim, 1 - Math.exp(-dt * 5.5));
        if (distance > 300) {
          this.moveUnit(unit, dx / distance, dy / distance, dt, scene, 1);
        } else {
          const strafe = Math.sin(scene.time * 0.8 + unit.wobble) * 0.45;
          this.moveUnit(unit, -dy / distance, dx / distance, dt, scene, strafe);
        }
        if (unit.cooldown <= 0 && distance < 960) {
          this.fire(unit, enemy.x, enemy.y, scene);
          unit.cooldown = 0.7 + Math.random() * 1.4;
          unit.flash = 0.1;
          if (Math.random() < 0.58) {
            enemy.hp -= 18 + Math.random() * 28;
            if (enemy.hp <= 0) this.killUnit(enemy, scene);
          }
        }
      } else {
        const center = scene.map.spawns[1 - unit.team];
        const dx = center.x - unit.x;
        const dy = center.y - unit.y;
        const distance = Math.max(1, Math.hypot(dx, dy));
        unit.angle = lerpAngle(unit.angle, Math.atan2(dy, dx), 1 - Math.exp(-dt * 1.4));
        unit.turret = lerpAngle(unit.turret, unit.angle, 1 - Math.exp(-dt * 2.5));
        this.moveUnit(unit, dx / distance, dy / distance, dt, scene, 0.8);
      }
    }
  }

  private updateStructures(scene: AttractScene, dt: number): void {
    for (const structure of scene.structures) {
      structure.cooldown -= dt;
      structure.flash = Math.max(0, structure.flash - dt);
      if (structure.kind !== "turret") continue;
      let target: AttractUnit | null = null;
      let nearest = 820;
      for (const unit of scene.units) {
        if (unit.dead || unit.team === structure.team) continue;
        const distance = Math.hypot(unit.x - structure.x, unit.y - structure.y);
        if (distance < nearest) {
          nearest = distance;
          target = unit;
        }
      }
      if (!target) continue;
      structure.angle = lerpAngle(structure.angle, Math.atan2(target.y - structure.y, target.x - structure.x), 1 - Math.exp(-dt * 4));
      if (structure.cooldown <= 0) {
        this.fireFrom(structure.team, structure.x, structure.y, target.x, target.y, scene);
        structure.flash = 0.11;
        structure.cooldown = 1.7 + Math.random() * 1.8;
        if (Math.random() < 0.4) {
          target.hp -= 12 + Math.random() * 18;
          if (target.hp <= 0) this.killUnit(target, scene);
        }
      }
    }
  }

  private moveUnit(
    unit: AttractUnit,
    dirX: number,
    dirY: number,
    dt: number,
    scene: AttractScene,
    throttle: number
  ): void {
    const map = scene.map;
    const step = unit.speed * throttle * dt;
    unit.x = clamp(unit.x + dirX * step, 160, map.width * map.tileSize - 160);
    unit.y = clamp(unit.y + dirY * step, 160, map.height * map.tileSize - 160);
  }

  private nearestEnemy(scene: AttractScene, unit: AttractUnit): AttractUnit | null {
    let best: AttractUnit | null = null;
    let bestDistance = 1050;
    for (const other of scene.units) {
      if (other.dead || other.team === unit.team) continue;
      const distance = Math.hypot(other.x - unit.x, other.y - unit.y);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = other;
      }
    }
    return best;
  }

  private fire(unit: AttractUnit, targetX: number, targetY: number, scene: AttractScene): void {
    const barrel = UNIT_STYLE[unit.kind]?.barrel ?? 20;
    this.fireFrom(
      unit.team,
      unit.x + Math.cos(unit.turret) * barrel,
      unit.y + Math.sin(unit.turret) * barrel,
      targetX,
      targetY,
      scene
    );
  }

  private fireFrom(team: TeamId, x: number, y: number, targetX: number, targetY: number, scene: AttractScene): void {
    scene.effects.push({ kind: "tracer", team, x, y, toX: targetX, toY: targetY, age: 0, ttl: 0.13, size: 1 });
  }

  private killUnit(unit: AttractUnit, scene: AttractScene): void {
    unit.dead = true;
    unit.respawnAt = scene.time + 4 + Math.random() * 5;
    scene.effects.push({
      kind: "blast",
      team: unit.team,
      x: unit.x,
      y: unit.y,
      age: 0,
      ttl: 0.9,
      size: 22 + Math.random() * 14
    });
    this.shake = Math.min(6, this.shake + 2.2);
  }

  private respawn(unit: AttractUnit, scene: AttractScene): void {
    const spawn = scene.map.spawns[unit.team];
    const angle = Math.random() * Math.PI * 2;
    unit.x = spawn.x + Math.cos(angle) * (80 + Math.random() * 260);
    unit.y = spawn.y + Math.sin(angle) * (80 + Math.random() * 260);
    unit.hp = unit.maxHp;
    unit.dead = false;
    unit.cooldown = 0.5 + Math.random();
    unit.angle = Math.atan2(spawn.y - unit.y, spawn.x - unit.x);
    unit.turret = unit.angle;
  }

  private render(seconds: number): void {
    const context = this.context;
    const scene = this.scene;
    if (!context || !scene) return;
    const width = this.width;
    const height = this.height;
    context.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    context.fillStyle = "#070809";
    context.fillRect(0, 0, width, height);

    const baseScale = clamp(Math.min(width / 1560, height / 980), 0.64, 1.28);
    const scale = baseScale * (1 + Math.sin(seconds * 0.1 + scene.cameraPhase) * 0.035);
    const shakeX = (Math.random() - 0.5) * this.shake;
    const shakeY = (Math.random() - 0.5) * this.shake;

    context.save();
    context.translate(width * 0.5 + shakeX, height * 0.48 + shakeY);
    context.scale(scale, scale * VERTICAL_SQUASH);
    context.translate(-scene.camera.x, -scene.camera.y);

    this.drawTerrain(context, scene);
    this.drawRoads(context, scene);
    this.drawBasePads(context, scene);

    const structures = [...scene.structures].sort((a, b) => a.y - b.y);
    const units = scene.units.filter((unit) => !unit.dead).sort((a, b) => a.y - b.y);
    let structureIndex = 0;
    let unitIndex = 0;
    while (structureIndex < structures.length || unitIndex < units.length) {
      const nextStructure = structures[structureIndex];
      const nextUnit = units[unitIndex];
      if (!nextUnit || (nextStructure && nextStructure.y <= nextUnit.y)) {
        this.drawStructure(context, nextStructure, scene);
        structureIndex += 1;
      } else {
        this.drawUnit(context, nextUnit, scene);
        unitIndex += 1;
      }
    }

    this.drawEffects(context, scene);
    context.restore();
    this.drawAtmosphere(context, scene);
    this.drawFade(context);
  }

  private drawTerrain(context: CanvasRenderingContext2D, scene: AttractScene): void {
    const map = scene.map;
    const tile = map.tileSize;
    const scale = this.currentScale();
    const halfW = this.width / (2 * scale) + tile * 3;
    const halfH = this.height / (2 * scale * VERTICAL_SQUASH) + tile * 3;
    const minX = Math.max(0, Math.floor((scene.camera.x - halfW) / tile));
    const maxX = Math.min(map.width - 1, Math.ceil((scene.camera.x + halfW) / tile));
    const minY = Math.max(0, Math.floor((scene.camera.y - halfH) / tile));
    const maxY = Math.min(map.height - 1, Math.ceil((scene.camera.y + halfH) / tile));
    const ashen = map.theme === "ashen";

    context.fillStyle = ashen ? "#2a2924" : "#252d1d";
    context.fillRect(minX * tile, minY * tile, (maxX - minX + 1) * tile, (maxY - minY + 1) * tile);

    for (let ty = minY; ty <= maxY; ty += 1) {
      for (let tx = minX; tx <= maxX; tx += 1) {
        const terrain = map.terrain[ty * map.width + tx];
        const x = tx * tile;
        const y = ty * tile;
        const grain = hash(tx, ty, scene.seed);
        if (terrain === TERRAIN_GROUND) {
          context.fillStyle = ashen
            ? `rgba(${70 + grain * 18}, ${64 + grain * 15}, ${52 + grain * 12}, 0.5)`
            : `rgba(${48 + grain * 24}, ${62 + grain * 22}, ${33 + grain * 15}, 0.62)`;
          context.beginPath();
          context.arc(x + tile * (0.25 + grain * 0.5), y + tile * (0.25 + hash(ty, tx, scene.seed) * 0.5), tile * 0.48, 0, Math.PI * 2);
          context.fill();
          if (grain > 0.82) {
            context.strokeStyle = ashen ? "rgba(133,122,98,0.18)" : "rgba(129,146,77,0.22)";
            context.lineWidth = 1.2;
            context.beginPath();
            context.moveTo(x + tile * 0.36, y + tile * 0.66);
            context.lineTo(x + tile * 0.48, y + tile * 0.42);
            context.moveTo(x + tile * 0.52, y + tile * 0.7);
            context.lineTo(x + tile * 0.62, y + tile * 0.46);
            context.stroke();
          }
        } else if (terrain === TERRAIN_ROCK) {
          const cx = x + tile * 0.5;
          const cy = y + tile * 0.5;
          context.fillStyle = "rgba(12,14,13,0.25)";
          context.beginPath();
          context.ellipse(cx + 7, cy + 9, tile * 0.52, tile * 0.38, 0.25, 0, Math.PI * 2);
          context.fill();
          context.fillStyle = grain > 0.5 ? "#333a32" : "#2c332e";
          context.beginPath();
          context.moveTo(cx - tile * 0.44, cy + tile * 0.2);
          context.lineTo(cx - tile * 0.26, cy - tile * 0.34);
          context.lineTo(cx + tile * 0.12, cy - tile * 0.45);
          context.lineTo(cx + tile * 0.42, cy - tile * 0.05);
          context.lineTo(cx + tile * 0.32, cy + tile * 0.32);
          context.lineTo(cx - tile * 0.12, cy + tile * 0.4);
          context.closePath();
          context.fill();
          context.strokeStyle = "rgba(158,167,135,0.22)";
          context.lineWidth = 1.4;
          context.beginPath();
          context.moveTo(cx - tile * 0.2, cy - tile * 0.25);
          context.lineTo(cx + tile * 0.08, cy - tile * 0.32);
          context.lineTo(cx + tile * 0.3, cy - tile * 0.02);
          context.stroke();
        } else if (terrain === TERRAIN_WATER) {
          const cx = x + tile * 0.5;
          const cy = y + tile * 0.5;
          context.fillStyle = "#15373b";
          context.beginPath();
          context.arc(cx, cy, tile * 0.78, 0, Math.PI * 2);
          context.fill();
          context.strokeStyle = "rgba(125,190,190,0.18)";
          context.lineWidth = 1.4;
          const wave = Math.sin(scene.time * 0.7 + tx * 0.8 + ty) * 4;
          context.beginPath();
          context.moveTo(cx - tile * 0.32, cy + wave);
          context.quadraticCurveTo(cx, cy - 4 + wave, cx + tile * 0.32, cy + wave);
          context.stroke();
        } else if (terrain === TERRAIN_LAVA) {
          const cx = x + tile * 0.5;
          const cy = y + tile * 0.5;
          context.fillStyle = "#3d170c";
          context.beginPath();
          context.arc(cx, cy, tile * 0.78, 0, Math.PI * 2);
          context.fill();
          context.strokeStyle = `rgba(239,${82 + grain * 50},32,${0.5 + Math.sin(scene.time * 1.7 + tx) * 0.16})`;
          context.lineWidth = 2.2;
          context.beginPath();
          context.moveTo(cx - tile * 0.3, cy - tile * 0.1);
          context.lineTo(cx - tile * 0.05, cy + tile * 0.12);
          context.lineTo(cx + tile * 0.28, cy - tile * 0.04);
          context.stroke();
        } else if (terrain === TERRAIN_POOL) {
          context.fillStyle = "#11120e";
          context.beginPath();
          context.arc(x + tile * 0.5, y + tile * 0.5, tile * 0.34, 0, Math.PI * 2);
          context.fill();
          context.fillStyle = "rgba(220,157,55,0.7)";
          context.beginPath();
          context.arc(x + tile * 0.5, y + tile * 0.5, tile * 0.18, 0, Math.PI * 2);
          context.fill();
          context.strokeStyle = "rgba(255,197,93,0.55)";
          context.lineWidth = 1.2;
          context.beginPath();
          context.arc(x + tile * 0.5, y + tile * 0.5, tile * 0.25, 0, Math.PI * 2);
          context.stroke();
        }
      }
    }
  }

  private drawRoads(context: CanvasRenderingContext2D, scene: AttractScene): void {
    const [a, b] = scene.map.spawns;
    context.save();
    context.strokeStyle = "rgba(173,151,101,0.11)";
    context.lineWidth = 112;
    context.lineCap = "round";
    context.beginPath();
    context.moveTo(a.x, a.y);
    context.quadraticCurveTo(scene.map.width * scene.map.tileSize * 0.5, a.y - 500, b.x, b.y);
    context.stroke();
    context.strokeStyle = "rgba(38,32,23,0.2)";
    context.lineWidth = 38;
    context.beginPath();
    context.moveTo(a.x, a.y);
    context.quadraticCurveTo(scene.map.width * scene.map.tileSize * 0.5, a.y - 500, b.x, b.y);
    context.stroke();
    context.strokeStyle = "rgba(221,198,143,0.13)";
    context.lineWidth = 2;
    context.setLineDash([26, 34]);
    context.beginPath();
    context.moveTo(a.x, a.y);
    context.quadraticCurveTo(scene.map.width * scene.map.tileSize * 0.5, a.y - 500, b.x, b.y);
    context.stroke();
    context.restore();
  }

  private drawBasePads(context: CanvasRenderingContext2D, scene: AttractScene): void {
    for (const team of [0, 1] as TeamId[]) {
      const spawn = scene.map.spawns[team];
      const colors = TEAM_COLORS[team];
      const gradient = context.createRadialGradient(spawn.x, spawn.y, 12, spawn.x, spawn.y, 310);
      gradient.addColorStop(0, "rgba(8,10,10,0.18)");
      gradient.addColorStop(0.62, "rgba(14,16,15,0.26)");
      gradient.addColorStop(1, "rgba(10,12,11,0)");
      context.fillStyle = gradient;
      context.beginPath();
      context.arc(spawn.x, spawn.y, 310, 0, Math.PI * 2);
      context.fill();
      context.strokeStyle = `${colors.body}33`;
      context.lineWidth = 4;
      context.beginPath();
      context.arc(spawn.x, spawn.y, 230, 0.2, Math.PI * 1.35);
      context.stroke();
    }
  }

  private drawStructure(context: CanvasRenderingContext2D, structure: AttractStructure, scene: AttractScene): void {
    const colors = TEAM_COLORS[structure.team];
    context.save();
    context.translate(structure.x, structure.y);
    context.fillStyle = "rgba(0,0,0,0.42)";
    context.beginPath();
    context.ellipse(12, 18, structure.kind === "command-center" ? 96 : 68, structure.kind === "command-center" ? 48 : 35, 0.12, 0, Math.PI * 2);
    context.fill();

    if (structure.kind === "command-center") {
      context.fillStyle = "#151919";
      roundedRect(context, -74, -30, 148, 66, 9);
      context.fill();
      context.fillStyle = "#2e3533";
      roundedRect(context, -68, -46, 136, 58, 8);
      context.fill();
      context.strokeStyle = "rgba(195,213,199,0.18)";
      context.lineWidth = 2;
      roundedRect(context, -55, -36, 110, 36, 5);
      context.stroke();
      context.fillStyle = colors.body;
      context.fillRect(-66, 3, 132, 6);
      context.fillStyle = colors.light;
      context.fillRect(-32, -28, 22, 5);
      context.fillRect(10, -28, 22, 5);
      context.fillStyle = "#111";
      context.fillRect(-12, -4, 24, 20);
      context.strokeStyle = "rgba(145,207,193,0.7)";
      context.lineWidth = 2;
      context.beginPath();
      context.moveTo(0, -46);
      context.lineTo(0, -76);
      context.stroke();
      const blink = 0.35 + Math.sin(scene.time * 4 + structure.id) * 0.3;
      context.fillStyle = `rgba(255,109,71,${blink})`;
      context.beginPath();
      context.arc(0, -80, 4, 0, Math.PI * 2);
      context.fill();
    } else if (structure.kind === "land-factory") {
      context.fillStyle = "#131716";
      roundedRect(context, -66, -22, 132, 54, 7);
      context.fill();
      context.fillStyle = "#2b3230";
      roundedRect(context, -58, -38, 116, 48, 6);
      context.fill();
      context.fillStyle = "#090b0b";
      context.fillRect(-31, -25, 62, 27);
      context.strokeStyle = colors.body;
      context.lineWidth = 5;
      context.beginPath();
      context.moveTo(-58, -28);
      context.lineTo(58, -28);
      context.stroke();
      context.fillStyle = colors.light;
      context.fillRect(-54, -35, 22, 4);
      context.fillRect(32, -35, 22, 4);
      context.strokeStyle = "rgba(181,196,178,0.2)";
      context.lineWidth = 1.5;
      for (let line = 0; line < 3; line += 1) {
        context.beginPath();
        context.moveTo(-54, -18 + line * 7);
        context.lineTo(-35, -18 + line * 7);
        context.stroke();
      }
    } else {
      context.fillStyle = "#1d2321";
      context.beginPath();
      context.arc(0, 0, 31, 0, Math.PI * 2);
      context.fill();
      context.fillStyle = "#333c38";
      context.beginPath();
      context.arc(0, -8, 25, 0, Math.PI * 2);
      context.fill();
      context.save();
      context.rotate(structure.angle);
      context.fillStyle = "#111615";
      roundedRect(context, -8, -7, 47, 14, 5);
      context.fill();
      context.fillStyle = colors.body;
      roundedRect(context, 11, -4, 26, 8, 3);
      context.fill();
      if (structure.flash > 0) {
        context.fillStyle = "rgba(255,211,118,0.9)";
        context.beginPath();
        context.arc(40, 0, 8 + Math.random() * 5, 0, Math.PI * 2);
        context.fill();
      }
      context.restore();
      context.strokeStyle = colors.body;
      context.lineWidth = 3;
      context.beginPath();
      context.arc(0, 0, 35, 0.2, Math.PI * 1.35);
      context.stroke();
    }
    context.restore();
  }

  private drawUnit(context: CanvasRenderingContext2D, unit: AttractUnit, scene: AttractScene): void {
    const style = UNIT_STYLE[unit.kind] ?? { length: 30, width: 21, turret: 8, barrel: 20 };
    const colors = TEAM_COLORS[unit.team];
    context.save();
    context.translate(unit.x, unit.y);
    context.fillStyle = "rgba(0,0,0,0.45)";
    context.beginPath();
    context.ellipse(5, 8, style.length * 0.52, style.width * 0.42, unit.angle, 0, Math.PI * 2);
    context.fill();

    context.rotate(unit.angle);
    context.fillStyle = "#111514";
    roundedRect(context, -style.length / 2 - 2, -style.width / 2 - 2, style.length + 4, style.width / 3, 3);
    context.fill();
    roundedRect(context, -style.length / 2 - 2, style.width / 2 - style.width / 3 + 2, style.length + 4, style.width / 3, 3);
    context.fill();

    context.fillStyle = colors.body;
    roundedRect(context, -style.length / 2, -style.width / 2, style.length, style.width, 4);
    context.fill();
    context.fillStyle = colors.dark;
    roundedRect(context, -style.length * 0.34, -style.width * 0.32, style.length * 0.66, style.width * 0.64, 3);
    context.fill();
    context.fillStyle = colors.light;
    context.fillRect(-style.length * 0.2, -style.width * 0.46, style.length * 0.36, 2.2);
    context.fillStyle = "rgba(226,238,220,0.24)";
    context.fillRect(style.length * 0.34, -style.width * 0.25, 4, style.width * 0.5);

    context.save();
    context.rotate(unit.turret - unit.angle);
    context.fillStyle = colors.light;
    context.beginPath();
    context.arc(0, 0, style.turret, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = "#141918";
    roundedRect(context, 0, -2.2, style.barrel, 4.4, 2);
    context.fill();
    if (unit.flash > 0) {
      context.fillStyle = `rgba(255,213,128,${0.55 + unit.flash * 4})`;
      context.beginPath();
      context.moveTo(style.barrel, 0);
      context.lineTo(style.barrel + 15, -7);
      context.lineTo(style.barrel + 24, 0);
      context.lineTo(style.barrel + 15, 7);
      context.closePath();
      context.fill();
    }
    context.restore();
    context.restore();
    void scene;
  }

  private drawEffects(context: CanvasRenderingContext2D, scene: AttractScene): void {
    for (const effect of scene.effects) {
      const progress = effect.age / effect.ttl;
      if (effect.kind === "tracer") {
        const colors = TEAM_COLORS[effect.team];
        context.strokeStyle = colors.glow;
        context.lineWidth = 2.2;
        context.globalAlpha = 1 - progress;
        context.beginPath();
        context.moveTo(effect.x, effect.y);
        context.lineTo(effect.toX ?? effect.x, effect.toY ?? effect.y);
        context.stroke();
        context.globalAlpha = 1;
      } else {
        const radius = effect.size + progress * 62;
        const gradient = context.createRadialGradient(effect.x, effect.y, 0, effect.x, effect.y, radius);
        gradient.addColorStop(0, `rgba(255,247,210,${(1 - progress) * 0.95})`);
        gradient.addColorStop(0.18, `rgba(255,171,76,${(1 - progress) * 0.9})`);
        gradient.addColorStop(0.5, `rgba(208,75,28,${(1 - progress) * 0.56})`);
        gradient.addColorStop(1, "rgba(43,31,24,0)");
        context.fillStyle = gradient;
        context.beginPath();
        context.arc(effect.x, effect.y, radius, 0, Math.PI * 2);
        context.fill();
        context.fillStyle = `rgba(28,29,27,${Math.min(0.32, progress * 0.38)})`;
        for (let puff = 0; puff < 3; puff += 1) {
          const puffAge = progress - puff * 0.09;
          if (puffAge <= 0) continue;
          context.beginPath();
          context.arc(
            effect.x + Math.sin(puff * 4.2 + effect.age * 5) * (12 + puffAge * 28),
            effect.y - puffAge * 44 - puff * 8,
            9 + puffAge * 30,
            0,
            Math.PI * 2
          );
          context.fill();
        }
      }
    }
  }

  private drawAtmosphere(context: CanvasRenderingContext2D, scene: AttractScene): void {
    const width = this.width;
    const height = this.height;
    const glow = context.createRadialGradient(width * 0.34, height * 0.2, 0, width * 0.34, height * 0.2, width * 0.72);
    glow.addColorStop(0, "rgba(218,155,93,0.09)");
    glow.addColorStop(0.48, "rgba(163,115,74,0.025)");
    glow.addColorStop(1, "rgba(0,0,0,0)");
    context.fillStyle = glow;
    context.fillRect(0, 0, width, height);

    for (const mote of this.dust) {
      context.fillStyle = `rgba(216,201,172,${mote.alpha})`;
      context.beginPath();
      context.arc(mote.x * width, mote.y * height, mote.size, 0, Math.PI * 2);
      context.fill();
    }

    // Slight vignette keeps the middle readable while the edges fall away.
    const vignette = context.createRadialGradient(width * 0.5, height * 0.46, height * 0.15, width * 0.5, height * 0.46, width * 0.78);
    vignette.addColorStop(0, "rgba(0,0,0,0)");
    vignette.addColorStop(1, "rgba(0,0,0,0.5)");
    context.fillStyle = vignette;
    context.fillRect(0, 0, width, height);

    // A tiny recording light flickers like an observation drone.
    context.font = "10px 'Space Grotesk Variable', monospace";
    if (Math.floor(scene.time * 2) % 2 === 0) {
      context.fillStyle = "rgba(240,92,48,0.75)";
      context.beginPath();
      context.arc(width - 66, height - 25, 3, 0, Math.PI * 2);
      context.fill();
    }
    context.fillStyle = "rgba(213,203,185,0.28)";
    context.fillText("REC", width - 54, height - 22);
    void scene;
  }

  private drawFade(context: CanvasRenderingContext2D): void {
    if (this.fade >= 1) return;
    context.fillStyle = `rgba(5,6,7,${1 - this.fade})`;
    context.fillRect(0, 0, this.width, this.height);
  }

  private currentScale(): number {
    return clamp(Math.min(this.width / 1560, this.height / 980), 0.64, 1.28);
  }
}
