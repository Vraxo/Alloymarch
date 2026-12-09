import * as THREE from "three";
import type { MatchView } from "../viewState";

/**
 * Steam fog of war.
 *
 * The shape of what is hidden comes from the simulation. Everything the player
 * *sees* is vapour, and it is all painted into a single canvas because that is
 * the only way to guarantee the fog never brightens ground the commander can
 * see:
 *
 * - the canvas carries the per-tile visibility mask, eased and blurred so
 *   vision borders roll rather than staircase;
 * - on top of it, a drifting cloud field and fine vapour grain modulate the
 *   alpha, so the bank moves continuously instead of being a static silhouette;
 * - the cloud field is shaded from its own gradient, so the bank reads as a
 *   lit solid with a bright crest and a shadowed trough.
 *
 * Two thin veils sit above the bank to give it height. They are deliberately
 * kept low: a tall sheet parallaxes against the terrain when the camera pans,
 * and stops lining up with its own coverage.
 *
 * An earlier version laid additive steam cards over the whole map and gave
 * them the raw 256px texture stretched across ~4000 world units. Additive
 * light ignores the mask, so it washed out the entire battlefield, and the
 * stretched texture turned what was left into giant crystal facets. The
 * texture is gone; the detail is generated at canvas resolution instead.
 */

/** A lid over the map, plus an optional raised veil above it. */
interface FogSheet {
  mesh: THREE.Mesh;
  baseY: number;
  /** Detail veils ride higher and thinner than the lid. */
  veil: boolean;
}

/**
 * Canvas pixels per tile. The bank has no meaningful detail at a finer scale
 * than about one pixel per world unit, and the canvas is regenerated on the CPU
 * every frame, so this is also the main cost knob: 6 px/tile meant a 372x300
 * canvas and ~10 ms a repaint.
 */
const FOG_RESOLUTION = 4;
/** Extra fog beyond the playfield so its rectangle is never visible. */
const FOG_SKIRT_TILES = 3;
const UNSEEN_ALPHA = 0.94;
const EXPLORED_ALPHA = 0.5;
/** Time constant for tiles fading in or out as vision changes. */
const ALPHA_TAU = 0.22;
/**
 * Repaint cadence. The cloud field drifts continuously, so this *has* to keep
 * running; there is no "settled" state to go idle in. Twice the display rate,
 * with vision changes closing in on three, is enough for this sized canvas.
 */
const ANIMATION_INTERVAL = 1 / 30;
const TRANSITION_INTERVAL = 1 / 45;
/**
 * Slowest cadence the field will fall back to on a struggling device.
 *
 * The vapour is the most expensive thing the scene repaints, and it is the
 * least important: if the machine cannot hold its frame time, halving the fog
 * rate is invisible next to a stuttering match.
 */
const MIN_ANIMATION_INTERVAL = 1 / 12;

const BAYER_4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/**
 * Pre-baked vapour grain, tiled across the canvas.
 *
 * Sampling noise per pixel cost about as much as everything else in a repaint
 * put together (a `Math.sin` hash, 111k times a frame); a wrapped lookup into
 * this table is a memory read instead. Scrolling it slowly keeps it from
 * reading as a fixed pattern.
 */
const GRAIN_SIZE = 64;
function createGrainTile(): Float32Array {
  const tile = new Float32Array(GRAIN_SIZE * GRAIN_SIZE);
  for (let y = 0; y < GRAIN_SIZE; y += 1) {
    for (let x = 0; x < GRAIN_SIZE; x += 1) {
      tile[y * GRAIN_SIZE + x] = hash(x * 3 + y * 17, y * 5 + x * 29);
    }
  }
  return tile;
}

/**
 * Integer hash. `Math.sin`-based hashing is fine for a one-off texture but is
 * far too slow inside a per-frame loop: it was the single largest cost in a fog
 * repaint. A few multiplies and shifts give the same white noise for free.
 */
function hash(x: number, y: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise; used for the cloud field. */
function valueNoise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy);
  const b = hash(ix + 1, iy);
  const c = hash(ix, iy + 1);
  const d = hash(ix + 1, iy + 1);
  const top = a + (b - a) * u;
  const bottom = c + (d - c) * u;
  return top + (bottom - top) * v;
}

export class FogField {
  private readonly group = new THREE.Group();
  private readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D | null;
  private readonly texture: THREE.CanvasTexture;
  private readonly sheets: FogSheet[] = [];
  private readonly alpha: Float32Array;
  private readonly smoothing: Float32Array;
  private readonly grain = createGrainTile();
  private readonly image: ImageData | null;
  private alphaReady = false;
  private transitioning = false;
  private paintedAt = -1;
  private dirty = true;
  private elapsed = 0;
  /** Multiplier on the repaint interval; raised when frames start slipping. */
  private cadenceThrottle = 1;

  constructor(private readonly map: { width: number; height: number; tileSize: number }) {
    const pixelWidth = (map.width + FOG_SKIRT_TILES * 2) * FOG_RESOLUTION;
    const pixelHeight = (map.height + FOG_SKIRT_TILES * 2) * FOG_RESOLUTION;
    this.canvas = document.createElement("canvas");
    this.canvas.width = pixelWidth;
    this.canvas.height = pixelHeight;
    this.context = this.canvas.getContext("2d");
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.alpha = new Float32Array(map.width * map.height);
    this.smoothing = new Float32Array(map.width * map.height);
    // One ImageData for the life of the field: allocating half a megabyte at
    // 30 Hz is pure GC pressure.
    this.image = this.context ? this.context.createImageData(pixelWidth, pixelHeight) : null;

    const worldWidth = (map.width + FOG_SKIRT_TILES * 2) * map.tileSize;
    const worldHeight = (map.height + FOG_SKIRT_TILES * 2) * map.tileSize;
    const centerX = (map.width * map.tileSize) / 2;
    const centerZ = (map.height * map.tileSize) / 2;

    // The lid carries the whole bank. The single veil above it only thickens
    // the silhouette of tall props; it is faint, and because both read the same
    // canvas they can never disagree about what is hidden.
    const layout = [
      { y: 0.5, veil: false, opacity: 1 },
      { y: 30, veil: true, opacity: 0.3 }
    ];

    for (const entry of layout) {
      const material = new THREE.MeshBasicMaterial({
        map: this.texture,
        transparent: true,
        depthWrite: false,
        // Fog only has colour where the player has no vision, so covering tall
        // props there is correct and depth testing would only clip it.
        depthTest: false,
        opacity: entry.opacity,
        // Normal blending, never additive: additive light ignores the mask and
        // washes the whole battlefield out, which is exactly what it did.
        blending: THREE.NormalBlending
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(worldWidth, worldHeight), material);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(centerX, entry.y, centerZ);
      // Drawn after the terrain and props, lid first, veil over it.
      mesh.renderOrder = entry.veil ? 7 : 6;
      mesh.visible = false;
      mesh.frustumCulled = false;
      this.sheets.push({ mesh, baseY: entry.y, veil: entry.veil });
      this.group.add(mesh);
    }

    this.group.name = "fog-field";
  }

  get object(): THREE.Object3D {
    return this.group;
  }

  /** Mark the visibility mask as stale; the next sync must repaint. */
  markDirty(): void {
    this.dirty = true;
  }

  /** Drop the eased mask so a rebound scene starts clear rather than inheriting. */
  reset(): void {
    this.alphaReady = false;
    this.paintedAt = -1;
    this.dirty = true;
  }

  /**
   * Slow the repaint cadence down (or speed it back up). Called by the scene's
   * frame-time watcher: on a device that cannot hold its budget, the vapour is
   * the cheapest thing to sacrifice.
   */
  setThrottled(throttled: boolean): void {
    // A quarter of the rate: 30 Hz becomes ~7.5 Hz, which is still enough for
    // a slow-drifting bank, and gives three quarters of the CPU back.
    this.cadenceThrottle = throttled ? 4 : 1;
  }

  sync(view: MatchView, dt: number): void {
    this.elapsed += Math.max(0, Math.min(0.25, dt));
    const visible = view.fogMode !== "none";
    for (const sheet of this.sheets) sheet.mesh.visible = visible;
    if (!visible) {
      view.fogDirty = false;
      this.dirty = false;
      return;
    }

    // The cloud field drifts every frame, so a repaint is never wasted: there
    // is no settled state to go idle in. A view that has just been told its
    // vision changed skips the wait, so a sighting lands on the same frame.
    const urgent = this.dirty || view.fogDirty;
    const base = this.transitioning ? TRANSITION_INTERVAL : ANIMATION_INTERVAL;
    const interval = Math.max(base * this.cadenceThrottle, MIN_ANIMATION_INTERVAL);
    if (!urgent && this.paintedAt >= 0 && this.elapsed - this.paintedAt < interval) return;
    this.repaintMask(view, dt);
    view.fogDirty = false;
    this.dirty = false;
    this.paintedAt = this.elapsed;
  }

  private repaintMask(view: MatchView, dt: number): void {
    const context = this.context;
    if (!context) return;
    const width = this.map.width;
    const height = this.map.height;
    const raw = this.alpha;
    const smooth = this.smoothing;

    // Ease each tile toward its new fog level rather than snapping the border.
    const ease = this.alphaReady ? 1 - Math.exp(-Math.max(0.001, dt) / ALPHA_TAU) : 1;
    let moving = false;
    for (let index = 0; index < raw.length; index += 1) {
      const target =
        view.visible[index] === 2 ? 0 : view.explored[index] === 1 ? EXPLORED_ALPHA : UNSEEN_ALPHA;
      const delta = target - raw[index];
      if (Math.abs(delta) > 0.002) moving = true;
      raw[index] += Math.abs(delta) < 0.001 ? delta : delta * ease;
    }
    this.alphaReady = true;
    this.transitioning = moving;

    // 5x5 gaussian so vision borders read as a rolling bank, not a staircase.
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

    // Coarse cloud field, one noise sample per 3x3 block, bilinearly
    // interpolated. Sampling noise per pixel here would dominate the repaint,
    // and the fine grain is derived from the wave itself rather than a second
    // field.
    const coarseW = Math.ceil(this.canvas.width / 3) + 2;
    const coarseH = Math.ceil(this.canvas.height / 3) + 2;
    const coarse = new Float32Array(coarseW * coarseH);
    const time = this.elapsed;
    for (let gy = 0; gy < coarseH; gy += 1) {
      for (let gx = 0; gx < coarseW; gx += 1) {
        const px = gx * 3;
        const py = gy * 3;
        // Two smooth octaves at different scales and drift speeds, so the bank
        // billows instead of repeating. Both have to be *smooth*: a white-noise
        // term here (even at 20%) shows up as television static, because the
        // pattern is only three canvas pixels across.
        const broad = valueNoise(px * 0.016 + time * 0.030, py * 0.016 - time * 0.022);
        const fine = valueNoise(px * 0.047 - time * 0.052, py * 0.047 + time * 0.044);
        coarse[gy * coarseW + gx] = broad * 0.66 + fine * 0.34;
      }
    }
    const coarsen = (gx: number, gy: number): number =>
      coarse[
        Math.min(coarseH - 1, Math.max(0, gy)) * coarseW + Math.min(coarseW - 1, Math.max(0, gx))
      ];

    const image = this.image ?? context.createImageData(this.canvas.width, this.canvas.height);
    const data = image.data;
    const canvasWidth = this.canvas.width;
    const grain = this.grain;
    // Scroll the grain slowly so it never reads as a fixed pattern.
    const grainX = Math.floor(time * 7) & (GRAIN_SIZE - 1);
    const grainY = Math.floor(time * 4) & (GRAIN_SIZE - 1);
    for (let py = 0; py < this.canvas.height; py += 1) {
      const cgy = Math.floor(py / 3);
      const ty = py / 3 - cgy;
      for (let px = 0; px < canvasWidth; px += 1) {
        const mapX = px + 0.5 - FOG_SKIRT_TILES * FOG_RESOLUTION;
        const mapY = py + 0.5 - FOG_SKIRT_TILES * FOG_RESOLUTION;
        let alpha: number;
        if (mapX >= 0 && mapY >= 0 && mapX < mapPixelWidth && mapY < mapPixelHeight) {
          alpha = sample(mapX, mapY);
        } else {
          // Outside the playfield fog rolls in from the nearest visible edge, so
          // the rectangle of the overlay is never readable as an edge.
          const edgeAlpha = sample(
            Math.min(mapPixelWidth - 1, Math.max(0, mapX)),
            Math.min(mapPixelHeight - 1, Math.max(0, mapY))
          );
          const outsideTiles =
            Math.max(0, -mapX, mapX - mapPixelWidth, -mapY, mapY - mapPixelHeight) / FOG_RESOLUTION;
          const feather = Math.min(1, outsideTiles / 2.2);
          alpha = edgeAlpha + (UNSEEN_ALPHA - edgeAlpha) * feather;
        }

        const cgx = Math.floor(px / 3);
        const sx = px / 3 - cgx;
        const v00 = coarsen(cgx, cgy);
        const v10 = coarsen(cgx + 1, cgy);
        const v01 = coarsen(cgx, cgy + 1);
        const v11 = coarsen(cgx + 1, cgy + 1);
        const wave = (v00 * (1 - sx) + v10 * sx) * (1 - ty) + (v01 * (1 - sx) + v11 * sx) * ty;

        // Multiplicative, so ground the commander can see stays perfectly clear.
        // The span is what makes the bank billow rather than sit flat: without
        // it every unseen tile lands on the same alpha and the fog reads as a
        // solid grey sheet no matter how much noise went into it.
        alpha *= 0.8 + wave * 0.3;

        // Shade it like a mass of cloud. Crests — where the field is high, and
        // where it is rising fastest in x — catch a little light; the troughs
        // behind them sink into shadow. The tonal span is deliberately narrow:
        // the fog is *dark* cloud, so this reads as density, not as weather
        // being lit from inside.
        const gradient = coarsen(cgx + 2, cgy) - coarsen(cgx - 2, cgy);
        // Gentle: a steep gradient here turns the smooth field into hard
        // blobs with dark rims, which looks like cell shading rather than fog.
        let shade = 0.3 + (wave - 0.5) * 0.7 + gradient * 1.4;
        shade = shade < 0 ? 0 : shade > 1 ? 1 : shade;
        // A breath of grain, from the tiled table. Only a few levels: enough to
        // break the gradient, not enough to read as television static.
        const speck = grain[((py + grainY) & (GRAIN_SIZE - 1)) * GRAIN_SIZE + ((px + grainX) & (GRAIN_SIZE - 1))];
        shade += (speck - 0.5) * 0.06;

        const edgePixels = Math.min(px, py, canvasWidth - 1 - px, this.canvas.height - 1 - py);
        const edgeFade = Math.min(1, edgePixels / (FOG_RESOLUTION * 1.4));
        alpha *= edgeFade * edgeFade;

        // Ordered dither kills banding in the soft gradients without speckle.
        const dither = (BAYER_4[(py & 3) * 4 + (px & 3)] / 16 - 0.5) / 255;

        const offset = (py * canvasWidth + px) * 4;
        // Dark, cold cloud rather than steam: slate blue-black in the troughs,
        // a dusty grey-blue on the shallowest crests. It must never approach
        // white — this is unexplored ground being hidden, not lit vapour, and
        // bright fog reads as a whiteout the moment it covers half the screen.
        data[offset] = 16 + shade * 54;
        data[offset + 1] = 21 + shade * 60;
        data[offset + 2] = 30 + shade * 66;
        data[offset + 3] = Math.max(0, Math.min(1, alpha + dither)) * 255;
      }
    }
    context.putImageData(image, 0, 0);
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    for (const sheet of this.sheets) {
      sheet.mesh.geometry.dispose();
      (sheet.mesh.material as THREE.Material).dispose();
    }
    this.texture.dispose();
  }
}

export function createFogField(map: { width: number; height: number; tileSize: number }): FogField {
  return new FogField(map);
}
