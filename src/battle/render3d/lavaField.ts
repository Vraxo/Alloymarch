import * as THREE from "three";
import { clampByte } from "../../engine/math";
import type { MatchMap } from "../../game/types";

/**
 * Lava.
 *
 * It used to be one instanced quad per lava tile: a grid of 1.005-tile squares,
 * each a flat orange with a rock texture, so the caldera read as sharp orange
 * squares with visible seams laid on the grass. Reported as "the lava cells are
 * sharp squares and don't blend realistically into their surroundings", which is
 * precisely what drawing a tile per cell produces.
 *
 * Three things fix that, and they are the same three the water needed:
 *
 *  - **No per-cell geometry.** One sheet spans the whole playfield; the shape
 *    comes from a feathered mask, so there are no square edges and no seams.
 *  - **A molten surface, not paint.** A crust of dark, cooled rock with glowing
 *    seams between the plates, the way a real lava field looks from above. The
 *    seams drift and the whole field pulses slowly.
 *  - **A shore.** The mask is blurred with a noise-warped edge and the crust
 *    fades out over it, so the molten rock meets the ground instead of being
 *    stamped onto it. A dark basalt rim under the edge completes the join.
 */

/** Mask pixels per map tile. 16 is enough for a smooth shore at this zoom. */
const MASK_RESOLUTION = 16;
/** How far the feathered edge reaches, in mask pixels. */
const FEATHER = 9;
/** Crust plate size: inverse world units. 0.028 puts plates 25-70 units across. */
const SCALE = 0.028;
/** How thin the glowing seams between the plates are. */
const SEAM_SHARPNESS = 4;
/** Overall brightness of the molten field, in linear pre-tonemap units. */
const GLOW = 1.45;

export interface LavaField {
  mesh: THREE.Group;
  update: (dt: number) => void;
  /** The feathered coverage mask, exposed so tests can measure the edge. */
  mask: { width: number; height: number; data: Uint8ClampedArray };
}

export function createLavaField(map: MatchMap, lavaTiles: { x: number; y: number }[]): LavaField | null {
  if (typeof document === "undefined") return null;
  if (lavaTiles.length === 0) return null;
  const width = map.width * map.tileSize;
  const height = map.height * map.tileSize;

  const mask = buildLavaMask(map, lavaTiles);
  if (!mask) return null;

  const maskTexture = new THREE.CanvasTexture(mask.canvas);
  maskTexture.minFilter = THREE.LinearFilter;
  maskTexture.magFilter = THREE.LinearFilter;
  maskTexture.generateMipmaps = false;
  maskTexture.colorSpace = THREE.NoColorSpace;

  // The sheet is emissive and unlit: lava glows from below, and a directional
  // light on it only produces a plastic sheen. The base colour is white because
  // `diffuseColor` is what the crust shader writes into — a dark colour here
  // would multiply the molten orange down to brown.
  const material = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    alphaMap: maskTexture,
    transparent: true,
    depthWrite: false,
    // Additive would wash the crust out to white where the seam glow overlaps;
    // normal blending keeps the dark crust dark.
    blending: THREE.NormalBlending
  });
  const clock = { time: 0 };
  const uniforms = applyLavaShader(material);

  const geometry = new THREE.PlaneGeometry(width, height);
  geometry.rotateX(-Math.PI / 2);
  const sheet = new THREE.Mesh(geometry, material);
  sheet.position.set(width / 2, 1.2, height / 2);
  sheet.renderOrder = -2;

  // The rim: a slightly larger, unlit plate just below the sheet, so the shore
  // steps down through dark basalt instead of ending at a bright edge.
  const rim = new THREE.Mesh(
    geometry,
    new THREE.MeshBasicMaterial({
      color: 0x1a1210,
      alphaMap: maskTexture,
      transparent: true,
      opacity: 0.9,
      depthWrite: false
    })
  );
  rim.position.set(width / 2, 0.6, height / 2);
  rim.scale.set(1.012, 1, 1.012);
  rim.renderOrder = -3;

  const group = new THREE.Group();
  group.name = "lava-field";
  group.add(rim, sheet);

  return {
    mesh: group,
    mask: { width: mask.width, height: mask.height, data: mask.data },
    update: (dt: number) => {
      clock.time += dt;
      uniforms.uLavaTime.value = clock.time;
    }
  };
}

/**
 * Push the blurred edge of a lava mask around, so it rolls instead of following
 * the tile grid.
 *
 * Pure, and in place: the canvas work is only the rasterisation and the blur, so
 * the part that actually shapes the shore is testable without a rasteriser.
 * `data` is opaque greyscale, one byte per pixel, as an `alphaMap` needs.
 *
 * The interior is forced fully opaque — thinning it only punched pinholes
 * through the middle of the field — and only the shore (below 0.82 coverage) is
 * displaced by the low-frequency warp.
 */
export function featherLavaMask(data: Uint8ClampedArray, width: number, height: number): void {
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      const current = data[offset] / 255;
      if (current > 0.82) {
        data[offset] = 255;
        data[offset + 1] = 255;
        data[offset + 2] = 255;
        continue;
      }
      const warp =
        Math.sin(x * 0.055 + Math.sin(y * 0.031) * 2.1) * 0.5 +
        Math.sin(y * 0.047 - 1.2 + Math.sin(x * 0.026) * 1.7) * 0.5;
      const value = clampByte(current * 255 + warp * 90 * (1 - current));
      data[offset] = value;
      data[offset + 1] = value;
      data[offset + 2] = value;
      data[offset + 3] = 255;
    }
  }
}

/**
 * Feathered coverage mask for the lava.
 *
 * Painted at 16 pixels per tile, then blurred and noise-warped: a hard tile edge
 * becomes an irregular, rolling shore. The body of the field stays fully opaque
 * so the molten surface is not washed out by the ground showing through.
 */
function buildLavaMask(
  map: MatchMap,
  lavaTiles: { x: number; y: number }[]
): { canvas: HTMLCanvasElement; width: number; height: number; data: Uint8ClampedArray } | null {
  const maskWidth = map.width * MASK_RESOLUTION;
  const maskHeight = map.height * MASK_RESOLUTION;
  const canvas = document.createElement("canvas");
  canvas.width = maskWidth;
  canvas.height = maskHeight;
  const context = canvas.getContext("2d");
  if (!context) return null;

  context.fillStyle = "#000000";
  context.fillRect(0, 0, maskWidth, maskHeight);
  context.fillStyle = "#ffffff";
  for (const tile of lavaTiles) {
    context.fillRect(
      tile.x * MASK_RESOLUTION,
      tile.y * MASK_RESOLUTION,
      MASK_RESOLUTION,
      MASK_RESOLUTION
    );
  }

  // Blur the hard cells into a shore, then push the edge around with low
  // frequency noise so it rolls instead of following the tile grid.
  const soft = document.createElement("canvas");
  soft.width = maskWidth;
  soft.height = maskHeight;
  const softContext = soft.getContext("2d");
  if (!softContext) return null;
  softContext.fillStyle = "#000000";
  softContext.fillRect(0, 0, maskWidth, maskHeight);
  softContext.filter = `blur(${FEATHER / 2}px)`;
  softContext.drawImage(canvas, 0, 0);
  softContext.filter = "none";

  const image = softContext.getImageData(0, 0, maskWidth, maskHeight);
  featherLavaMask(image.data, maskWidth, maskHeight);
  softContext.putImageData(image, 0, 0);

  // The dark rim outside the field is a scaled-up second plate, not a second
  // texture: one mask, two meshes.
  return { canvas: soft, width: maskWidth, height: maskHeight, data: image.data };
}

/**
 * Inject the molten-crust shader into the sheet's basic material.
 *
 * The crust is a noise field split into plates: dark cooled rock, with glowing
 * seams wherever two plates meet. Seams drift slowly and the glow breathes, so
 * the caldera reads as something hot rather than a printed texture.
 */
function applyLavaShader(material: THREE.MeshBasicMaterial): { uLavaTime: { value: number } } {
  const timeUniform = { value: 0 };
  const uniforms = { uLavaTime: timeUniform };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uLavaTime = timeUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vLavaWorld;`
      )
      .replace(
        "#include <project_vertex>",
        `#include <project_vertex>
        vLavaWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform float uLavaTime;
        varying vec3 vLavaWorld;

        float lavaHash(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.23);
          return fract(p.x * p.y);
        }

        float lavaNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          float a = lavaHash(i);
          float b = lavaHash(i + vec2(1.0, 0.0));
          float c = lavaHash(i + vec2(0.0, 1.0));
          float d = lavaHash(i + vec2(1.0, 1.0));
          return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
        }

        float lavaFbm(vec2 p) {
          float total = 0.0;
          float weight = 0.0;
          float amplitude = 0.5;
          // Three octaves, normalised: four put a speckle on the crust that read
          // as grit rather than as cooled rock.
          for (int octave = 0; octave < 3; octave += 1) {
            total += lavaNoise(p) * amplitude;
            weight += amplitude;
            p = p * 2.07 + 13.7;
            amplitude *= 0.5;
          }
          return total / weight;
        }`
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        {
          // World-space, so neighbouring tiles share one continuous field.
          // 0.028 per world unit puts the crust plates at 25-70 world units
          // across, which is lava-field scale at the battle camera.
          vec2 p = vLavaWorld.xz * ${SCALE.toFixed(4)};
          float drift = uLavaTime * 0.02;
          float plates = lavaFbm(p + vec2(drift, drift * 0.6));
          // Ridged: the boundaries between plates become thin bright seams.
          float seams = 1.0 - abs(plates * 2.0 - 1.0);
          seams = pow(clamp(seams, 0.0, 1.0), ${SEAM_SHARPNESS.toFixed(1)});
          // Cooling: a slow swell so the glow is never static.
          float pulse = 0.82 + 0.18 * sin(uLavaTime * 0.7 + plates * 9.0);
          vec3 crust = vec3(0.16, 0.07, 0.05);
          vec3 molten = vec3(0.95, 0.30, 0.06);
          vec3 hot = vec3(1.0, 0.72, 0.30);
          vec3 colour = mix(crust, molten, smoothstep(0.25, 0.80, plates));
          colour = mix(colour, hot, seams);
          // Overwritten, not multiplied: the base colour is white so this is the
          // final albedo. The scene tone-maps, so emissive values above 1 are the
          // only way to make lava read as *hot* rather than as flat orange paint.
          diffuseColor.rgb = colour * pulse * ${GLOW.toFixed(2)};
        }`
      );
  };
  material.customProgramCacheKey = () => "lava-surface";
  return uniforms;
}
