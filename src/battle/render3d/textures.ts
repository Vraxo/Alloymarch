import * as THREE from "three";

/**
 * Small procedural surface maps shared by every model material.
 *
 * The models stay low-poly, but untextured StandardMaterial primitives read as
 * coloured plastic at the battle camera's zoom. These maps add pitting, grime
 * and scratches in a consistent grey so the material colour still carries the
 * faction palette. They are generated once and reused; there is no external
 * art dependency.
 */

export type SurfaceKind = "metal" | "rock" | "paint" | "ground";

function hash(x: number, y: number, seed: number): number {
  const value = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453;
  return value - Math.floor(value);
}

function paintMetal(context: CanvasRenderingContext2D, size: number): void {
  context.fillStyle = "#d4d2cc";
  context.fillRect(0, 0, size, size);

  // Broad, low-contrast blotches of oxidised metal.
  for (let index = 0; index < 90; index += 1) {
    const x = hash(index, 3, 11) * size;
    const y = hash(index, 7, 19) * size;
    const radius = 8 + hash(index, 5, 23) * 36;
    const shade = 168 + Math.floor(hash(index, 9, 31) * 42);
    const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, `rgba(${shade}, ${shade}, ${shade}, 0.16)`);
    gradient.addColorStop(1, `rgba(${shade}, ${shade}, ${shade}, 0)`);
    context.fillStyle = gradient;
    context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }

  // Fine pitting.
  for (let index = 0; index < 4200; index += 1) {
    const value = 130 + Math.floor(hash(index, 13, 41) * 110);
    context.fillStyle = `rgba(${value}, ${value}, ${value}, ${0.22 + hash(index, 17, 43) * 0.4})`;
    const sizePx = hash(index, 19, 47) > 0.92 ? 2 : 1;
    context.fillRect(hash(index, 23, 53) * size, hash(index, 29, 59) * size, sizePx, sizePx);
  }

  // Sparse scratches and weld marks.
  context.lineWidth = 1;
  for (let index = 0; index < 26; index += 1) {
    const x = hash(index, 31, 61) * size;
    const y = hash(index, 37, 67) * size;
    const length = 14 + hash(index, 41, 71) * 90;
    const angle = (hash(index, 43, 73) - 0.5) * 1.2;
    const light = hash(index, 47, 79) > 0.5;
    context.strokeStyle = light ? "rgba(246, 244, 238, 0.32)" : "rgba(52, 48, 44, 0.26)";
    context.beginPath();
    context.moveTo(x, y);
    context.lineTo(x + Math.cos(angle) * length, y + Math.sin(angle) * length);
    context.stroke();
  }
}

function paintRock(context: CanvasRenderingContext2D, size: number): void {
  context.fillStyle = "#cfccc4";
  context.fillRect(0, 0, size, size);

  // Sedimentary mottling.
  for (let index = 0; index < 140; index += 1) {
    const x = hash(index, 2, 13) * size;
    const y = hash(index, 4, 17) * size;
    const radius = 5 + hash(index, 6, 21) * 30;
    const value = 148 + Math.floor(hash(index, 8, 27) * 82);
    context.fillStyle = `rgba(${value}, ${value - 3}, ${value - 7}, 0.2)`;
    context.beginPath();
    context.ellipse(x, y, radius, radius * (0.35 + hash(index, 10, 29) * 0.6), hash(index, 12, 33) * Math.PI, 0, Math.PI * 2);
    context.fill();
  }

  // Grit and pores.
  for (let index = 0; index < 5200; index += 1) {
    const value = 90 + Math.floor(hash(index, 14, 37) * 120);
    context.fillStyle = `rgba(${value}, ${value}, ${value}, ${0.2 + hash(index, 16, 39) * 0.35})`;
    context.fillRect(hash(index, 18, 41) * size, hash(index, 20, 43) * size, 1, 1);
  }

  // Hairline cracks.
  context.lineWidth = 1;
  for (let index = 0; index < 18; index += 1) {
    let x = hash(index, 22, 47) * size;
    let y = hash(index, 24, 49) * size;
    context.strokeStyle = "rgba(48, 44, 39, 0.34)";
    context.beginPath();
    context.moveTo(x, y);
    for (let step = 0; step < 6; step += 1) {
      x += (hash(index, step + 30, 51) - 0.5) * 34;
      y += (hash(index, step + 40, 53) - 0.5) * 34;
      context.lineTo(x, y);
    }
    context.stroke();
  }
}

function paintPaint(context: CanvasRenderingContext2D, size: number): void {
  context.fillStyle = "#e0ddd6";
  context.fillRect(0, 0, size, size);
  for (let index = 0; index < 3200; index += 1) {
    const value = 168 + Math.floor(hash(index, 33, 71) * 70);
    context.fillStyle = `rgba(${value}, ${value}, ${value}, ${0.12 + hash(index, 35, 73) * 0.3})`;
    context.fillRect(hash(index, 37, 75) * size, hash(index, 39, 77) * size, 1, 1);
  }
  // Chipped paint flecks exposing darker alloy beneath.
  for (let index = 0; index < 34; index += 1) {
    const x = hash(index, 41, 79) * size;
    const y = hash(index, 43, 81) * size;
    const radius = 1.5 + hash(index, 45, 83) * 4;
    context.fillStyle = "rgba(76, 72, 66, 0.42)";
    context.beginPath();
    context.ellipse(x, y, radius, radius * 0.6, hash(index, 47, 85) * Math.PI, 0, Math.PI * 2);
    context.fill();
  }
}

function paintGround(context: CanvasRenderingContext2D, size: number): void {
  context.fillStyle = "#ecebe2";
  context.fillRect(0, 0, size, size);
  for (let index = 0; index < 9000; index += 1) {
    const value = 188 + Math.floor(hash(index, 49, 91) * 64);
    context.fillStyle = `rgba(${value}, ${value}, ${value}, ${0.18 + hash(index, 51, 93) * 0.28})`;
    const px = hash(index, 53, 95) * size;
    const py = hash(index, 55, 97) * size;
    context.fillRect(px, py, 1, 1);
  }
  for (let index = 0; index < 200; index += 1) {
    const x = hash(index, 57, 99) * size;
    const y = hash(index, 59, 101) * size;
    const radius = 1 + hash(index, 61, 103) * 2.4;
    context.fillStyle = "rgba(112, 108, 98, 0.2)";
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fill();
  }
}

const painters: Record<SurfaceKind, (context: CanvasRenderingContext2D, size: number) => void> = {
  metal: paintMetal,
  rock: paintRock,
  paint: paintPaint,
  ground: paintGround
};

const cache = new Map<string, THREE.Texture | null>();
const canvasCache = new Map<SurfaceKind, HTMLCanvasElement | null>();
const sharedTextures = new Set<THREE.Texture>();

/**
 * Returns a repeating grey surface map, or null during server-side rendering
 * and unit tests where there is no canvas. Callers must spread the material
 * options conditionally: passing `map: null` would surface a Three warning.
 */
export function surfaceTexture(kind: SurfaceKind, repeatX = 2, repeatY = repeatX): THREE.Texture | null {
  if (typeof document === "undefined") return null;
  const key = `${kind}:${repeatX}:${repeatY}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;

  let canvas = canvasCache.get(kind);
  if (canvas === undefined) {
    canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 256;
    const context = canvas.getContext("2d");
    if (!context) {
      canvasCache.set(kind, null);
      cache.set(key, null);
      return null;
    }
    painters[kind](context, 256);
    canvasCache.set(kind, canvas);
  }
  if (!canvas) {
    cache.set(key, null);
    return null;
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(repeatX, repeatY);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 4;
  sharedTextures.add(texture);
  cache.set(key, texture);
  return texture;
}

/**
 * Terrain teardown disposes per-match maps. Shared surface maps outlive a single
 * battle (model materials cache them), so callers must leave them alone.
 */
export function isSharedSurfaceTexture(texture: THREE.Texture | null | undefined): boolean {
  return Boolean(texture && sharedTextures.has(texture));
}
