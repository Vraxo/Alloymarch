import * as THREE from "three";

/**
 * Procedural water.
 *
 * Every earlier version of the lake was *a texture scrolled across a slab*, and
 * each was reported as wrong for the same underlying reason: a static image slid
 * along a plane is not water, and at the battle camera's oblique angle the slide
 * is obvious. The symptoms, in order, were ruled bars (painted strokes), a
 * visible grid (a sine lattice), and finally "still looks foggy and like a
 * scrolling pattern of fog" (warped fbm: soft greyscale mottling with no scale
 * to it, sliding across the surface).
 *
 * Water is not a pattern, it is a *spectrum of travelling waves*. Three things
 * make it read as water, and none of them survives a scrolling texture:
 *
 *  - **Dispersion.** Short waves travel more slowly than long ones. Scroll one
 *    image and every wavelength moves at the same rate, which is the visual
 *    signature of a moving picture rather than a moving surface.
 *  - **Scale.** Amplitude falls off with wave number, so crests are visible at
 *    many sizes at once instead of one blurry blob scale.
 *  - **Aperiodicity.** No two waves share a period, so the surface never repeats
 *    within a map. (An earlier version used integer wave numbers on a repeating
 *    tile — the correct answer when sampling a *texture*, and the reason the same
 *    puddle came back every 220 world units here.)
 *
 * The shading itself is deliberately plain: a normal bent by the chop, a sky
 * reflection that strengthens at grazing angles, and a sun glint. The height
 * field barely touches the colour — driving colour from height turned the lake
 * into pale blobs with dark outlines, which is not what water looks like.
 *
 * `waterHeightAt` / `waterSlopeAt` are an exact CPU twin of the GLSL. There is no
 * GLSL compiler or headless browser in this repo's test environment, so the
 * shader is verified through the twin, and a test asserts the two wave lists
 * agree so the twin cannot drift away from what ships.
 */

/**
 * The wave spectrum, as the shader receives it.
 *
 * `kx`/`ky` are radians per world unit, so the wavelength is `2π / |k|`.
 * Directions come from the golden angle (evenly spread, no two parallel, no
 * clustered sectors that would beat into a plaid). Wavelengths run geometrically
 * from a 300-unit swell down to 7-unit ripples, and amplitude falls off linearly
 * with wavelength so every scale carries weight.
 */
export const WATER_WAVES: { kx: number; ky: number; amplitude: number; phase: number }[] = [
  { kx: 0.01995, ky: 0.00639, amplitude: 1.0, phase: 0.0 },
  { kx: -0.02444, ky: 0.01126, amplitude: 0.7784, phase: 2.399 },
  { kx: -0.01338, ky: 0.03187, amplitude: 0.6059, phase: 4.798 },
  { kx: 0.01498, ky: 0.04181, amplitude: 0.4716, phase: 0.914 },
  { kx: 0.05047, ky: 0.0266, amplitude: 0.3671, phase: 3.313 },
  { kx: -0.07089, ky: 0.0186, amplitude: 0.2858, phase: 5.712 },
  { kx: -0.05102, ky: 0.07914, amplitude: 0.2224, phase: 1.828 },
  { kx: 0.02035, ky: 0.11924, amplitude: 0.1731, phase: 4.227 },
  { kx: 0.12276, ky: 0.0953, amplitude: 0.1348, phase: 0.343 },
  { kx: -0.19899, ky: 0.01625, amplitude: 0.1049, phase: 2.742 },
  { kx: -0.1744, ky: 0.18808, amplitude: 0.0817, phase: 5.141 },
  { kx: -0.002, ky: 0.32951, amplitude: 0.0636, phase: 1.257 },
  { kx: 0.28406, ky: 0.31388, amplitude: 0.0495, phase: 3.656 },
  { kx: 0.54147, ky: 0.05083, amplitude: 0.0385, phase: 6.055 },
  { kx: -0.55704, ky: 0.42174, amplitude: 0.03, phase: 2.171 },
  { kx: -0.1617, ky: 0.88291, amplitude: 0.0233, phase: 4.57 }
];

/**
 * Overall steepness of the surface.
 *
 * The spectrum's own mean slope is 0.106; scaling by this gives a mean tilt of
 * about 8 degrees and a 90th percentile of 13 — a working sea rather than a
 * mirror or a storm.
 */
export const WATER_TILT = 2.6;

/**
 * Deep-water dispersion constant: the *phase* speed of a wave is
 * `WATER_SPEED * sqrt(|k|) / |k|`, so long waves outrun short ones.
 */
const WATER_SPEED = 1.15;

/** Angular frequency of a wave with the given wave number. */
export function waterAngularSpeed(magnitude: number): number {
  return WATER_SPEED * Math.sqrt(magnitude);
}

function magnitudeOf(wave: { kx: number; ky: number }): number {
  return Math.hypot(wave.kx, wave.ky);
}

/** Exact CPU twin of the GLSL height field, in world units. */
export function waterHeightAt(x: number, z: number, time: number): number {
  let height = 0;
  for (const wave of WATER_WAVES) {
    const phase = wave.kx * x + wave.ky * z + wave.phase;
    height += wave.amplitude * Math.sin(phase - waterAngularSpeed(magnitudeOf(wave)) * time);
  }
  return height;
}

/** Exact CPU twin of the GLSL surface slope, already scaled to real steepness. */
export function waterSlopeAt(x: number, z: number, time: number): { x: number; z: number } {
  let slopeX = 0;
  let slopeZ = 0;
  for (const wave of WATER_WAVES) {
    const phase = wave.kx * x + wave.ky * z + wave.phase;
    const derivative = wave.amplitude * Math.cos(phase - waterAngularSpeed(magnitudeOf(wave)) * time);
    slopeX += derivative * wave.kx;
    slopeZ += derivative * wave.ky;
  }
  return { x: slopeX * WATER_TILT, z: slopeZ * WATER_TILT };
}

/**
 * The fragment-stage injection.
 *
 * Written as a string so it can be injected with `onBeforeCompile`: the material
 * keeps every `MeshStandardMaterial` feature (lights, shadows, roughness) and
 * gains a procedural, animated surface, with no texture to scroll and no second
 * material system to maintain.
 */
function fragmentChunk(): string {
  // One unrolled call per wave. Arrays of structs with constant initialisers are
  // GLSL ES 3.00; three.js compiles this material's shader as GLSL ES 1.00, where
  // they are a compile error (a black lake, with no JS error at all). Unrolled
  // function calls are valid in both.
  const calls = WATER_WAVES.map(
    (wave) =>
      `      waterAdd(p, t, vec2(${wave.kx.toFixed(5)}, ${wave.ky.toFixed(5)}), ${wave.amplitude.toFixed(4)}, ${wave.phase.toFixed(4)}, height, slope);`
  ).join("\n");
  return /* glsl */ `
    uniform float uWaterTime;
    varying vec3 vWaterWorld;

    const float WATER_TILT = ${WATER_TILT.toFixed(3)};
    const float WATER_SPEED = ${WATER_SPEED.toFixed(3)};

    // One travelling wave, mirrored exactly by waterSlopeAt() / waterHeightAt()
    // in waterTexture.ts.
    void waterAdd(vec2 p, float t, vec2 dir, float amplitude, float wavePhase, inout float height, inout vec2 slope) {
      // Long waves travel faster than short ones, so the surface resolves itself
      // instead of sliding as a single image. Mirrors waterAngularSpeed().
      float omega = WATER_SPEED * sqrt(length(dir));
      float angle = dot(dir, p) + wavePhase - omega * t;
      height += amplitude * sin(angle);
      slope += amplitude * cos(angle) * dir;
    }

    void waterSample(vec2 p, float t, out float height, out vec2 slope) {
      height = 0.0;
      slope = vec2(0.0);
${calls}
      slope *= WATER_TILT;
    }

    /**
     * The surface, in the two places the standard material can still be
     * influenced: the shading normal (view space, which is what the light loop
     * reads) and the diffuse colour.
     */
    void waterSurface(vec2 p, vec3 eyePosition, inout vec3 normal, inout vec3 diffuse) {
      // The sheet is white so this is the real albedo. Open-water teal, a touch
      // brighter than mid so the sky sheen has somewhere to sit.
      vec3 body = vec3(0.212, 0.545, 0.588);

      float height;
      vec2 slope;
      waterSample(p, uWaterTime, height, slope);

      // The plane's normal is world +Y. Carry it, and the world-space slope that
      // tilts it, through the view matrix: the light loop below works entirely in
      // view space, so a world-space normal here would light the lake as if it
      // were standing on its side.
      vec3 upView = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
      vec3 slopeView = (viewMatrix * vec4(slope.x, 0.0, slope.y, 0.0)).xyz;
      normal = normalize(upView - slopeView);

      // Colour is almost entirely the material's teal. Only the smallest lift on
      // the tallest crests: driving colour from height made pale blobs with dark
      // outlines, i.e. exactly the fog pattern this replaced.
      float crest = smoothstep(0.55, 1.6, height);
      diffuse = body * (0.94 + crest * 0.14);

      // Fresnel. Looking along the surface, water is a sky mirror; looking
      // straight down, it is water. The battle camera looks down at about 40
      // degrees, so this is what makes the far end of a lake read as a surface
      // rather than as a painted floor.
      float facing = clamp(abs(dot(normal, normalize(eyePosition))), 0.0, 1.0);
      float fresnel = pow(1.0 - facing, 4.0);
      diffuse = mix(diffuse, diffuse * 0.62 + vec3(0.20, 0.30, 0.36), fresnel * 0.85);
    }
  `;
}

const VERTEX_CHUNK = /* glsl */ `
  varying vec3 vWaterWorld;
`;

/**
 * Give a standard material the procedural water surface.
 *
 * `onBeforeCompile` keeps the lighting model; the clock is pushed into the live
 * uniform every frame by the caller, so the waves advance with the match.
 */
export function applyWaterSurface(
  material: THREE.MeshStandardMaterial,
  state: { time: number }
): void {
  const chunk = fragmentChunk();
  // The shader's uniform object is the only handle on the clock after compile,
  // so keep it here; a recompile (a new quality tier) simply replaces it.
  let uniforms: { uWaterTime?: { value: number } } | null = null;
  material.userData.waterUniforms = () => uniforms;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uWaterTime = { value: state.time };
    uniforms = shader.uniforms;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${VERTEX_CHUNK}`)
      .replace(
        "#include <project_vertex>",
        `#include <project_vertex>
        vWaterWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${chunk}`)
      // Applied after the base normal is known but before the light loop reads
      // it. There is no normal map any more, so the tangent-space step is a
      // no-op here.
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
        waterSurface(vWaterWorld.xz, vViewPosition, normal, diffuseColor.rgb);`
      );
  };
  // `onBeforeCompile` alone leaves the program cache keyed on the default
  // material, so this injection would share a program with unrelated materials.
  material.customProgramCacheKey = () => "water-surface";
}
