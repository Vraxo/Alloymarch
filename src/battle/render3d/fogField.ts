import * as THREE from "three";
import type { MatchView } from "../viewState";

/**
 * Steam fog of war.
 *
 * The *shape* of what is hidden comes from the simulation; everything the
 * player sees is vapour built on top of it:
 *
 * - one **mask** canvas carries the per-tile visibility, blurred and eased so
 *   vision borders roll rather than staircase. It is deliberately static in
 *   texture space: moving it would slide the fog off the tiles it is hiding.
 * - one **detail** texture of steam is scrolled and rotated over the whole
 *   bank. This is what actually animates, and because it flows independently
 *   of the mask, the fog looks alive without any tile ever being covered twice.
 * - two thin **veils** sit slightly above the bank. They are kept low on
 *   purpose: a high sheet parallaxes against the terrain when the camera pans
 *   and stops lining up with its own coverage, which is what makes layered fog
 *   look like a floating sticker. At 26 and 58 units they only thicken the
 *   silhouette of tall props, which is physically what steam does.
 *
 * The bank is additive over the ground tint and lit from above, so dense areas
 * read as bright, backlit vapour instead of flat grey paint.
 */

/** The visibility lid, plus a few soft detail cards above it. */
interface FogSheet {
  mesh: THREE.Mesh;
  baseY: number;
  /** Per-sheet drift rate and offset for the detail texture. */
  drift: number;
  phase: number;
  /** Additive detail card carried by this sheet, if any. */
  detail: THREE.Mesh | null;
}

const FOG_RESOLUTION = 6;
/** Extra fog beyond the playfield so its rectangle is never visible. */
const FOG_SKIRT_TILES = 3;
const UNSEEN_ALPHA = 0.82;
const EXPLORED_ALPHA = 0.4;
/** Time constant for tiles fading in or out as vision changes. */
const ALPHA_TAU = 0.22;
/** Repaint cadence at rest, and while a vision border is dissolving. */
const ANIMATION_INTERVAL = 0.09;
const TRANSITION_INTERVAL = 0.032;

const BAYER_4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

function hash(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

/** Smooth three-octave value noise; used for cloud and detail. */
function valueNoise(x0: number, y0: number): number {
  const octave = (x: number, y: number): number => {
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
    return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
  };
  return (
    octave(x0, y0) * 0.56 +
    octave(x0 * 2.03 + 13.1, y0 * 2.03 + 7.7) * 0.29 +
    octave(x0 * 4.07 + 5.3, y0 * 4.07 + 19.4) * 0.15
  );
}

/**
 * Tileable steam texture: soft billows with a tight vapour grain, warm grey so
 * it reads as condensation rather than dark smoke.
 */
function createSteamTexture(): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) return null;
  const image = context.createImageData(size, size);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      // Sample on a torus so the tile repeats seamlessly in both axes.
      const angleX = (x / size) * Math.PI * 2;
      const angleY = (y / size) * Math.PI * 2;
      const torusX = Math.cos(angleX) * 3.2 + 4;
      const torusY = Math.sin(angleX) * 3.2 + 4;
      const torusZ = Math.cos(angleY) * 3.2 + 4;
      const torusW = Math.sin(angleY) * 3.2 + 4;
      const bank = valueNoise(torusX + torusZ * 0.5, torusY + torusW * 0.5);
      const grain = valueNoise(torusX * 3.4 + torusW, torusY * 3.4 + torusZ);
      const curl = valueNoise(torusX * 1.7 + bank * 5, torusZ * 1.7 - bank * 5);
      let value = bank * 0.52 + curl * 0.33 + grain * 0.15;
      value = Math.max(0, Math.min(1, (value - 0.26) * 2.2));
      value = value * value * (3 - 2 * value);
      const offset = (y * size + x) * 4;
      image.data[offset] = 176 + Math.round(value * 56);
      image.data[offset + 1] = 186 + Math.round(value * 52);
      image.data[offset + 2] = 190 + Math.round(value * 48);
      image.data[offset + 3] = Math.round(value * 255);
    }
  }
  context.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 4;
  return texture;
}

export class FogField {
  private readonly group = new THREE.Group();
  private readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D | null;
  private readonly texture: THREE.CanvasTexture;
  private readonly steam: THREE.CanvasTexture | null;
  private readonly sheets: FogSheet[] = [];
  private readonly alpha: Float32Array;
  private readonly smoothing: Float32Array;
  private alphaReady = false;
  private transitioning = false;
  private paintedAt = -1;
  private dirty = true;
  private elapsed = 0;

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
    this.steam = createSteamTexture();

    const worldWidth = (map.width + FOG_SKIRT_TILES * 2) * map.tileSize;
    const worldHeight = (map.height + FOG_SKIRT_TILES * 2) * map.tileSize;
    const centerX = (map.width * map.tileSize) / 2;
    const centerZ = (map.height * map.tileSize) / 2;

    // Low stack: the lid itself, then two veils that thicken the silhouette
    // without parallaxing away from their own coverage.
    const layout = [
      { y: 0.5, drift: 1, phase: 0 },
      { y: 26, drift: 1.5, phase: 41.7 },
      { y: 58, drift: 2.1, phase: 88.2 }
    ];

    for (const entry of layout) {
      const material = new THREE.MeshBasicMaterial({
        map: this.texture,
        transparent: true,
        depthWrite: false,
        // Fog only has colour where the player has no vision, so covering tall
        // props there is correct and depth testing would only clip it.
        depthTest: false,
        opacity: 1,
        toneMapped: false
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(worldWidth, worldHeight), material);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(centerX, entry.y, centerZ);
      // Drawn after the terrain and props, one after another, bottom first.
      mesh.renderOrder = 5 + Math.round(entry.y / 26);
      mesh.visible = false;
      mesh.frustumCulled = false;

      let detail: THREE.Mesh | null = null;
      if (this.steam) {
        // A private texture instance per card: the offset lives on the texture,
        // so sharing one would make every veil scroll in lockstep.
        const detailTexture = this.steam.clone();
        detailTexture.needsUpdate = true;
        const detailMaterial = new THREE.MeshBasicMaterial({
          map: detailTexture,
          transparent: true,
          depthWrite: false,
          depthTest: false,
          opacity: 0.5,
          // Additive: the detail *brightens* the bank where the vapour is dense,
          // which is what makes it look backlit and wet rather than dusty.
          blending: THREE.AdditiveBlending,
          color: 0x9fb4bc,
          toneMapped: false
        });
        detail = new THREE.Mesh(new THREE.PlaneGeometry(worldWidth, worldHeight), detailMaterial);
        detail.rotation.x = -Math.PI / 2;
        detail.rotation.z = hash(entry.phase, 3) * Math.PI;
        detail.position.set(centerX, entry.y + 4, centerZ);
        detail.renderOrder = mesh.renderOrder + 1;
        detail.visible = false;
        detail.frustumCulled = false;
        this.group.add(detail);
      }

      this.sheets.push({ mesh, baseY: entry.y, drift: entry.drift, phase: entry.phase, detail });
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
    this.dirty = true;
  }

  sync(view: MatchView, dt: number): void {
    this.elapsed += Math.max(0, Math.min(0.25, dt));
    const visible = view.fogMode !== "none";
    for (const sheet of this.sheets) {
      sheet.mesh.visible = visible;
      if (sheet.detail) sheet.detail.visible = visible;
    }
    if (!visible) {
      view.fogDirty = false;
      this.dirty = false;
      return;
    }

    this.animate();

    // The mask is cheap to rebuild but not free: only rebuild it when the
    // simulation says the shape changed, or while a border is still easing.
    if (!view.fogDirty && !this.dirty && !this.transitioning) return;
    const interval = this.transitioning ? TRANSITION_INTERVAL : ANIMATION_INTERVAL;
    if (this.paintedAt >= 0 && this.elapsed - this.paintedAt < interval) return;
    this.repaintMask(view, dt);
    view.fogDirty = false;
    this.dirty = false;
    this.paintedAt = this.elapsed;
  }

  /**
   * Everything that makes the bank move: the steam detail scrolls and rotates,
   * the veils bob on separate phases, and the whole stack breathes in opacity.
   * None of this touches the visibility mask, so the fog is never moved off the
   * tiles it hides.
   */
  private animate(): void {
    const time = this.elapsed;
    for (const [index, sheet] of this.sheets.entries()) {
      const t = time * sheet.drift;
      const material = sheet.mesh.material as THREE.MeshBasicMaterial;
      // Slow global pulse: fog density is never constant in real air.
      material.opacity = 0.94 + Math.sin(t * 0.55 + sheet.phase) * 0.06;

      // Veils rise and fall independently; the lid barely moves so its coverage
      // stays glued to the ground.
      const bob = index === 0 ? 0.4 : 5 + index * 2;
      sheet.mesh.position.y = sheet.baseY + Math.sin(t * 0.4 + index * 1.7) * bob;

      if (!sheet.detail) continue;
      const detailMaterial = sheet.detail.material as THREE.MeshBasicMaterial;
      if (detailMaterial.map) {
        // This is the real scroll, and it is two-dimensional: one slow drift
        // plus a creeping cross-drift, so the vapour never repeats visibly.
        detailMaterial.map.offset.set(
          t * 0.0085 + Math.sin(t * 0.11) * 0.01,
          -t * 0.0062 + Math.cos(t * 0.09) * 0.008
        );
      }
      detailMaterial.opacity = 0.3 + 0.17 * (0.5 + 0.5 * Math.sin(t * 0.7 + index));
      sheet.detail.rotation.z = hash(index, 7) * Math.PI + Math.sin(t * 0.05) * 0.06;
      sheet.detail.position.y = sheet.mesh.position.y + 4 + Math.sin(t * 0.55 + index) * 2;
    }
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

    // Coarse wave value, computed once per cell and reused for the dither
    // between neighbours: a per-pixel noise call here would cost more than the
    // rest of the repaint put together.
    const coarseW = Math.ceil(this.canvas.width / 3) + 2;
    const coarseH = Math.ceil(this.canvas.height / 3) + 2;
    const coarse = new Float32Array(coarseW * coarseH);
    const time = this.elapsed;
    for (let gy = 0; gy < coarseH; gy += 1) {
      for (let gx = 0; gx < coarseW; gx += 1) {
        const px = gx * 3;
        const py = gy * 3;
        const bank = valueNoise(px * 0.0115 + time * 0.021, py * 0.0115 - time * 0.015);
        const curl = valueNoise(px * 0.041 - time * 0.052, py * 0.041 + time * 0.041);
        coarse[gy * coarseW + gx] = bank * 0.7 + curl * 0.3;
      }
    }
    const coarsen = (gx: number, gy: number): number =>
      coarse[Math.min(coarseH - 1, Math.max(0, gy)) * coarseW + Math.min(coarseW - 1, Math.max(0, gx))];

    const image = context.createImageData(this.canvas.width, this.canvas.height);
    for (let py = 0; py < this.canvas.height; py += 1) {
      const cgy = Math.floor(py / 3);
      const ty = py / 3 - cgy;
      for (let px = 0; px < this.canvas.width; px += 1) {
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
        // Multiplicative so ground the commander can actually see stays clear.
        alpha *= 0.8 + wave * 0.3;

        // Brighter cores where the vapour is dense: this is what makes the fog
        // read as lit steam instead of a grey wash.
        const steamCore = Math.max(0, wave - 0.55) * 2.4;

        const edgePixels = Math.min(px, py, this.canvas.width - 1 - px, this.canvas.height - 1 - py);
        const edgeFade = Math.min(1, edgePixels / (FOG_RESOLUTION * 1.4));
        alpha *= edgeFade * edgeFade;

        // Ordered dither kills banding in the soft gradients without adding
        // speckle; a couple of levels of jitter is invisible at this size.
        const dither = (BAYER_4[(py & 3) * 4 + (px & 3)] / 16 - 0.5) / 255;
        const offset = (py * this.canvas.width + px) * 4;
        image.data[offset] = Math.round(9 + steamCore * 46);
        image.data[offset + 1] = Math.round(13 + steamCore * 44);
        image.data[offset + 2] = Math.round(19 + steamCore * 38);
        image.data[offset + 3] = Math.round(Math.max(0, Math.min(0.95, alpha + dither)) * 255);
      }
    }
    context.putImageData(image, 0, 0);
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    for (const sheet of this.sheets) {
      sheet.mesh.geometry.dispose();
      (sheet.mesh.material as THREE.Material).dispose();
      if (sheet.detail) {
        sheet.detail.geometry.dispose();
        const material = sheet.detail.material as THREE.MeshBasicMaterial;
        material.map?.dispose();
        material.dispose();
      }
    }
    this.texture.dispose();
    this.steam?.dispose();
  }
}

export function createFogField(map: { width: number; height: number; tileSize: number }): FogField {
  return new FogField(map);
}
