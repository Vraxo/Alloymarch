/**
 * Procedural water shading.
 *
 * Water is chaotic, not periodic. An earlier version drew near-horizontal
 * wavy strokes into a tile and used them as both colour and bump; at the
 * battle camera's oblique angle that read as ruled bars. A later version summed
 * a few sine waves, which is the textbook water normal map — but sines of
 * whole-number frequencies always interfere into a lattice, and on a repeating
 * tile that lattice is a visible grid.
 *
 * This warps value noise by another noise field before sampling it. The warp
 * breaks the lattice entirely, so what is left is a chaotic surface that still
 * tiles seamlessly (the warp is itself built from integer-frequency noise).
 */

const SIZE = 256;
/** Integer frequency of the warp field, so the tile stays seamless. */
const WARP_CYCLES = 3;
/**
 * Integer frequencies of the surface field. Coprime-ish keeps it from beating.
 *
 * These were [5, 7, 9] — five to nine wave cells across a whole tile. Repeated
 * every ~3.5 tiles on the lake that is one crest per ~25 world units, which at
 * the battle camera reads as a blurry cloud, not as water: the rendered tile
 * was literally a soft white cloud pattern (dumped and inspected) and the
 * normal map sat within 12 levels of flat. Choppy water needs many small
 * crests per tile, so the base frequency is now much higher and the ridge
 * octave carries real weight.
 */
const SURFACE_CYCLES = [11, 17, 23] as const;

function hash2(x: number, y: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Value noise sampled on a torus, so `x`/`y` in [0, 1) wrap exactly.
 *
 * Sampling on the torus is what makes the result tile: the lattice points at
 * x = 0 and x = 1 are literally the same lattice point, so there is no seam to
 * disguise. `cells` must be an integer.
 */
function torusNoise(x: number, y: number, cells: number, seed: number): number {
  const fx = x * cells;
  const fy = y * cells;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const tx = fx - ix;
  const ty = fy - iy;
  const u = tx * tx * (3 - 2 * tx);
  const v = ty * ty * (3 - 2 * ty);
  // Wrap lattice lookups around the torus.
  const wrap = (value: number): number => ((value % cells) + cells) % cells;
  const x0 = wrap(ix);
  const x1 = wrap(ix + 1);
  const y0 = wrap(iy);
  const y1 = wrap(iy + 1);
  const a = hash2(x0 * 73 + seed * 911, y0 * 131 + seed * 337);
  const b = hash2(x1 * 73 + seed * 911, y0 * 131 + seed * 337);
  const c = hash2(x0 * 73 + seed * 911, y1 * 131 + seed * 337);
  const d = hash2(x1 * 73 + seed * 911, y1 * 131 + seed * 337);
  const top = a + (b - a) * u;
  const bottom = c + (d - c) * u;
  return top + (bottom - top) * v;
}

/** Fractal sum of torus noise. */
function fbm(x: number, y: number, cells: number, octaves: number, seed: number): number {
  let value = 0;
  let amplitude = 0.5;
  let total = 0;
  let frequency = cells;
  for (let octave = 0; octave < octaves; octave += 1) {
    value += torusNoise(x, y, frequency, seed + octave * 17) * amplitude;
    total += amplitude;
    amplitude *= 0.5;
    frequency *= 2;
  }
  return value / total;
}

/** Ridge the noise into sharper crests, the way wind chop looks. */
function ridged(value: number): number {
  const centred = value * 2 - 1;
  return 1 - Math.abs(centred);
}

export interface WaterTextures {
  /** Brightness variation, used to break up the specular highlight. */
  color: HTMLCanvasElement;
  /** Tangent-space normal map. */
  normal: HTMLCanvasElement;
}

/**
 * Build the water colour and normal canvases. Pure data: the caller owns the
 * DOM canvases and decides when to upload them.
 */
export function buildWaterTextures(): WaterTextures {
  const colorCanvas = document.createElement("canvas");
  const normalCanvas = document.createElement("canvas");
  colorCanvas.width = normalCanvas.width = SIZE;
  colorCanvas.height = normalCanvas.height = SIZE;
  const colorContext = colorCanvas.getContext("2d");
  const normalContext = normalCanvas.getContext("2d");
  if (!colorContext || !normalContext) {
    return { color: colorCanvas, normal: normalCanvas };
  }

  const colorImage = colorContext.createImageData(SIZE, SIZE);
  const normalImage = normalContext.createImageData(SIZE, SIZE);

  // Height field first, so the normal is a real derivative of it rather than
  // an independent pattern that would not line up with the colour.
  const height = new Float32Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const u = x / SIZE;
      const v = y / SIZE;
      // Warp the lookup position by another noise field. This is what turns a
      // periodic lattice into something that looks like open water.
      const warpX = fbm(u, v, WARP_CYCLES, 2, 3) - 0.5;
      const warpY = fbm(u, v, WARP_CYCLES, 2, 7) - 0.5;
      const warpedU = u + warpX * 0.22;
      const warpedV = v + warpY * 0.22;
      // Wind chop is mostly *ridged* noise: sharp crests with rounded troughs.
      // A plain fbm sum washes out into blotches, which is what the old mix
      // (50% smooth, 30% smooth, 20% ridged) produced.
      const surface =
        ridged(fbm(warpedU, warpedV, SURFACE_CYCLES[0], 3, 11)) * 0.55 +
        fbm(warpedU, warpedV, SURFACE_CYCLES[1], 2, 23) * 0.25 +
        ridged(fbm(warpedU, warpedV, SURFACE_CYCLES[2], 2, 31)) * 0.2;
      height[y * SIZE + x] = surface;
    }
  }

  // Normalise to 0..1 so the shade range is predictable.
  let min = Infinity;
  let max = -Infinity;
  for (const value of height) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  const span = Math.max(0.0001, max - min);

  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const offset = (y * SIZE + x) * 4;
      const here = (height[y * SIZE + x] - min) / span;

      // Central differences, wrapping at the edges to keep the tile seamless.
      const left = height[y * SIZE + ((x - 1 + SIZE) % SIZE)];
      const right = height[y * SIZE + ((x + 1) % SIZE)];
      const up = height[((y - 1 + SIZE) % SIZE) * SIZE + x];
      const down = height[((y + 1) % SIZE) * SIZE + x];
      // Scale so the tilt is real without becoming a cliff. The previous 0.85
      // left the whole map inside 115..140 — effectively a flat sheet, so the
      // only thing the eye could see was the colour map's soft blotches.
      const nx = ((left - right) / span) * 2.6;
      const ny = ((up - down) / span) * 2.6;
      const nz = 1;
      const length = Math.hypot(nx, ny, nz);

      // The colour map modulates the material's own teal, so this is a
      // brightness multiplier, not paint: a wide, mostly-bright range keeps the
      // lake the colour of water while letting crests catch light.
      const level = Math.round((0.68 + here * 0.42) * 255);
      colorImage.data[offset] = Math.min(255, level);
      colorImage.data[offset + 1] = Math.min(255, level);
      colorImage.data[offset + 2] = Math.min(255, level);
      colorImage.data[offset + 3] = 255;

      normalImage.data[offset] = (nx / length) * 0.5 * 255 + 127.5;
      normalImage.data[offset + 1] = (ny / length) * 0.5 * 255 + 127.5;
      normalImage.data[offset + 2] = (nz / length) * 0.5 * 255 + 127.5;
      normalImage.data[offset + 3] = 255;
    }
  }

  colorContext.putImageData(colorImage, 0, 0);
  normalContext.putImageData(normalImage, 0, 0);
  return { color: colorCanvas, normal: normalCanvas };
}
