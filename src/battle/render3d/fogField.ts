import * as THREE from "three";
import { clamp, clampByte } from "../../engine/math";
import type { MatchView } from "../viewState";

/**
 * Cloud fog of war.
 *
 * The *shape* of what is hidden comes from the simulation; the vapour itself is
 * a fragment shader. Fog used to be painted into a canvas at four pixels per
 * tile — one texel every ~16 world units — and stretched across the map. Two
 * consequences, both of which the field reported:
 *
 *  - the bank's detail was quantised into 16-unit blocks, so drifting vapour
 *    read as a jagged pixel-art sprite sheet cycling its frames;
 *  - the whole repaint cost ~5-20 ms *per frame* on the CPU, which is why it was
 *    throttled to 12 Hz under load, which made the cycling worse.
 *
 * An analytic shader removes both at once. The mask is a ~10 KB data texture
 * that only changes when vision does, the drift is evaluated per pixel at full
 * resolution at whatever the display runs at, and there is no dither pattern to
 * see. It is also cheaper: two draw calls and a texture upload against a
 * per-pixel CPU loop.
 *
 * Rules the shader must keep, all of them learned the hard way:
 *  - ground the player can *see* is never covered (alpha is multiplied by the
 *    mask, which is exactly zero there);
 *  - the fog is dark, cold cloud, never a bright or additive wash;
 *  - it rolls in past the map edge so the overlay's rectangle is never visible.
 */

/** Extra fog beyond the playfield so its rectangle is never visible. */
const FOG_SKIRT_TILES = 3;
const UNSEEN_ALPHA = 0.94;
const EXPLORED_ALPHA = 0.5;
/** Time constant for tiles fading in or out as vision changes. */
const ALPHA_TAU = 0.22;
/**
 * Wind, in tiles per second. It was 0.019 x / 0.012 y, which read as a still
 * image: at that speed a cloud feature took about four minutes to cross itself
 * once the noise scale was applied. The bank is meant to *roll*, slowly but
 * visibly, so the speed is roughly quadrupled and the heading curves.
 */
const WIND_SPEED = 0.068;
/** Radians per second the wind slowly turns through, so the drift is not a rail. */
const WIND_TURN = 0.055;
/** How often the mask texture is uploaded. The drift itself is per frame. */
const ANIMATION_INTERVAL = 1 / 30;
const TRANSITION_INTERVAL = 1 / 45;
/**
 * Slowest cadence the mask will fall back to on a struggling device. The drift
 * keeps running at full rate; only the vision silhouette updates late, and a
 * silhouette that lags by a few frames is invisible.
 */
const MIN_ANIMATION_INTERVAL = 1 / 12;

interface FogSheet {
  mesh: THREE.Mesh;
  baseY: number;
  /** Detail veils ride higher and thinner than the lid. */
  veil: boolean;
}

const VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorld;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  varying vec3 vWorld;

  uniform sampler2D uMask;
  uniform vec2 uMapSize;      // playfield size in world units
  uniform float uTile;        // one tile, in world units
  uniform vec2 uDrift;        // accumulated wind offset, in tile units
  uniform float uTime;
  uniform float uMotion;      // 0..1 strength of the time-varying terms
  uniform vec3 uTrough;       // darkest cloud colour
  uniform vec3 uCrest;        // lit cloud colour
  uniform float uOpacity;     // lid 1.0, veil well under 1
  uniform float uSkirt;       // world units of fog beyond the map edge

  // Cheap smooth value noise. Hash is integer-free because GLSL ES 1.0 has no
  // reliable integer path on older mobile drivers.
  float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash(i);
    float b = hash(i + vec2(1.0, 0.0));
    float c = hash(i + vec2(0.0, 1.0));
    float d = hash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  /**
   * Four octaves, each at half the previous amplitude. Detail below about one
   * world unit is under a pixel at the battle camera and only aliases, so this
   * stops at four rather than adding a fifth.
   */
  float fbm(vec2 p) {
    float total = 0.0;
    float amplitude = 0.5;
    for (int octave = 0; octave < 4; octave += 1) {
      total += noise(p) * amplitude;
      p = p * 2.03 + 17.1;
      amplitude *= 0.5;
    }
    return total;
  }

  void main() {
    vec2 tileCoord = vWorld.xz / uTile;
    vec2 mapTiles = uMapSize / uTile;
    vec2 uv = tileCoord / mapTiles;

    // The visibility mask, bilinearly sampled by the GPU: a soft, continuous
    // silhouette with no visible stair-stepping at all.
    float mask = texture2D(uMask, clamp(uv, 0.0, 1.0)).r;

    // Outside the playfield the fog rolls in from the nearest edge, so the
    // overlay's own rectangle is never readable.
    vec2 outside = max(vec2(0.0, 0.0), max(-tileCoord, tileCoord - mapTiles));
    float beyond = (outside.x + outside.y) / uSkirt;
    mask = mix(mask, 1.0, clamp(beyond, 0.0, 1.0));

    // Wind. The warp field is sampled at a much coarser scale than the surface
    // so crests billow as whole masses instead of shimmering per pixel.
    vec2 wind = tileCoord * 0.22 + uDrift;

    // Slow shear: the masses deform against each other instead of sliding as
    // one rigid sheet. A small oscillation, not a spin — the bank should look
    // alive, not like it is being stirred.
    float shear = sin(uTime * 0.11) * 0.22 * uMotion;
    float cs = cos(shear);
    float sn = sin(shear);
    wind = mat2(cs, -sn, sn, cs) * wind;

    float warp = fbm(wind * 0.55 + vec2(uTime * 0.021, -uTime * 0.015) * uMotion);
    // Breath: the vapour swells and thins by a few percent on its own slow
    // cycle, so a still patch of fog is never actually still.
    float breath = 1.0 + sin(uTime * 0.37 + warp * 6.2831) * 0.13 * uMotion;
    vec2 surface = wind + (warp - 0.5) * 0.9 * breath;
    float body = fbm(surface * 1.35);
    // Ridged octave for the crest highlights: 1 - |2n-1|.
    float crest = 1.0 - abs(fbm(surface * 2.6 - 4.7) * 2.0 - 1.0);
    float density = body * 0.62 + crest * 0.38;

    // Tonal range: the cloud is a dark mass with lit crests. Deliberately
    // narrow and never approaching white — bright fog reads as a whiteout the
    // moment it covers half the screen.
    float shade = 0.18 + density * 0.82;
    vec3 colour = mix(uTrough, uCrest, shade);

    // Multiplicative on the mask, so visible ground is untouched no matter how
    // dense the field gets. The drift only makes the bank billow between 0.72
    // and 1.0 of its coverage; it must never lift the fog off hidden ground.
    float alpha = mask * (0.72 + density * 0.28) * uOpacity * (0.97 + 0.03 * breath);
    // A little extra body where the bank is densest, which is what gives it the
    // look of a solid mass rather than a tinted window.
    alpha = clamp(alpha * (0.86 + shade * 0.22), 0.0, 1.0);

    gl_FragColor = vec4(colour, alpha);
  }
`;

export class FogField {
  private readonly group = new THREE.Group();
  private readonly sheets: FogSheet[] = [];
  private readonly alpha: Float32Array;
  private readonly texture: THREE.DataTexture;
  private readonly pixel: Uint8Array<ArrayBuffer>;
  private alphaReady = false;
  private transitioning = false;
  private uploadAt = -1;
  private dirty = true;
  private elapsed = 0;
  /** Wind offset in tile units; advanced every frame so the drift never stops. */
  private readonly drift = new THREE.Vector2(0, 0);
  /** Multiplier on the upload interval; raised when frames start slipping. */
  private cadenceThrottle = 1;

  constructor(map: { width: number; height: number; tileSize: number }) {
    this.alpha = new Float32Array(map.width * map.height);
    this.pixel = new Uint8Array(map.width * map.height * 4) as Uint8Array<ArrayBuffer>;
    this.texture = new THREE.DataTexture(
      this.pixel,
      map.width,
      map.height,
      THREE.RGBAFormat,
      THREE.UnsignedByteType
    );
    // Linear so the GPU interpolates the silhouette: this is what makes the
    // vision border roll instead of staircase.
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.colorSpace = THREE.NoColorSpace;
    this.texture.needsUpdate = true;

    const worldWidth = (map.width + FOG_SKIRT_TILES * 2) * map.tileSize;
    const worldHeight = (map.height + FOG_SKIRT_TILES * 2) * map.tileSize;
    const centerX = (map.width * map.tileSize) / 2;
    const centerZ = (map.height * map.tileSize) / 2;

    const uniforms = () => ({
      uMask: { value: this.texture },
      uMapSize: { value: new THREE.Vector2(map.width * map.tileSize, map.height * map.tileSize) },
      uTile: { value: map.tileSize },
      uDrift: { value: this.drift },
      uTime: { value: 0 },
      // Slate blue-black in the troughs, a dusty grey-blue on the shallowest
      // crests. Both far below mid-grey: this hides unexplored ground, it is
      // not weather being lit from inside.
      uTrough: { value: new THREE.Color(0x0b1018) },
      // Must match the shader's uniform name: it samples `uCrest`. Supplying
      // `uLight` left the lit colour unbound at black, which is why the bank
      // read as a flat dark sheet with no structure in it at all.
      uCrest: { value: new THREE.Color(0x333d52) },
      uMotion: { value: 1 },
      uOpacity: { value: 1 },
      uSkirt: { value: FOG_SKIRT_TILES * map.tileSize }
    });

    // The lid carries the whole bank; the single veil above it only thickens
    // the silhouette of tall props. Both read the same mask, so they can never
    // disagree about what is hidden, and both are kept low: a tall sheet
    // parallaxes off its own coverage when the camera pans.
    const layout = [
      { y: 0.5, veil: false, opacity: 1 },
      { y: 30, veil: true, opacity: 0.3 }
    ];
    for (const entry of layout) {
      const settings = uniforms();
      settings.uOpacity.value = entry.opacity;
      const material = new THREE.ShaderMaterial({
        uniforms: settings,
        vertexShader: VERTEX_SHADER,
        fragmentShader: FRAGMENT_SHADER,
        transparent: true,
        // Never additive: additive light ignores the mask and washes the whole
        // battlefield out, which is exactly what it used to do.
        blending: THREE.NormalBlending,
        depthWrite: false,
        // Fog only has colour where the player has no vision, so covering tall
        // props there is correct and depth testing would only clip it.
        depthTest: false
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(worldWidth, worldHeight), material);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(centerX, entry.y, centerZ);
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

  /** Mark the visibility mask as stale; the next sync must re-upload it. */
  markDirty(): void {
    this.dirty = true;
  }

  /** Drop the eased mask so a rebound scene starts clear rather than inheriting. */
  reset(): void {
    this.alphaReady = false;
    this.uploadAt = -1;
    this.dirty = true;
  }

  /**
   * Slow the mask upload down (or speed it back up). Called by the scene's
   * frame-time watcher. The drift is unaffected: it costs one uniform.
   */
  setThrottled(throttled: boolean): void {
    this.cadenceThrottle = throttled ? 4 : 1;
  }

  sync(view: MatchView, dt: number): void {
    const step = clamp(dt, 0, 0.25);
    this.elapsed += step;
    // The wind always advances, whether or not the mask needs re-uploading. Its
    // heading turns slowly, so the bank curves across the field instead of
    // tracking one straight rail for the whole match.
    const heading = -0.55 + this.elapsed * WIND_TURN;
    this.drift.x += Math.cos(heading) * step * WIND_SPEED;
    this.drift.y += Math.sin(heading) * step * WIND_SPEED;

    const visible = view.fogMode !== "none";
    for (const sheet of this.sheets) sheet.mesh.visible = visible;
    for (const sheet of this.sheets) {
      const uniforms = (sheet.mesh.material as THREE.ShaderMaterial).uniforms;
      uniforms.uTime.value = this.elapsed;
    }
    if (!visible) {
      view.fogDirty = false;
      this.dirty = false;
      return;
    }

    const urgent = this.dirty || view.fogDirty;
    const base = this.transitioning ? TRANSITION_INTERVAL : ANIMATION_INTERVAL;
    const interval = Math.max(base * this.cadenceThrottle, MIN_ANIMATION_INTERVAL);
    if (!urgent && this.uploadAt >= 0 && this.elapsed - this.uploadAt < interval) return;
    this.repaintMask(view, step);
    view.fogDirty = false;
    this.dirty = false;
    this.uploadAt = this.elapsed;
  }

  /**
   * Ease each tile toward its new fog level and upload the mask. This is the
   * only per-frame CPU work left: a few thousand floats and a 10 KB texture.
   */
  private repaintMask(view: MatchView, dt: number): void {
    const raw = this.alpha;
    const ease = this.alphaReady ? 1 - Math.exp(-Math.max(0.001, dt) / ALPHA_TAU) : 1;
    let moving = false;
    const pixel = this.pixel;
    for (let index = 0; index < raw.length; index += 1) {
      const target =
        view.visible[index] === 2 ? 0 : view.explored[index] === 1 ? EXPLORED_ALPHA : UNSEEN_ALPHA;
      const delta = target - raw[index];
      if (Math.abs(delta) > 0.002) moving = true;
      raw[index] += Math.abs(delta) < 0.001 ? delta : delta * ease;
      // The mask is the eased fog *coverage*: 0 where the player can see, up to
      // UNSEEN_ALPHA over ground they have never looked at. The shader
      // multiplies its own drift by this, so it can never cover seen ground.
      const value = clampByte((raw[index] / UNSEEN_ALPHA) * 255);
      const offset = index * 4;
      pixel[offset] = value;
      pixel[offset + 1] = value;
      pixel[offset + 2] = value;
      pixel[offset + 3] = 255;
    }
    this.alphaReady = true;
    this.transitioning = moving;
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
