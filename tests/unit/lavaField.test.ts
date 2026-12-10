// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { createLavaField, featherLavaMask } from "../../src/battle/render3d/lavaField";
import { createMap } from "../../src/game/map";
import { TERRAIN_GROUND, TERRAIN_LAVA, TERRAIN_ROCK } from "../../src/game/types";

/**
 * Regression cover for "the lava cells are sharp squares and don't blend
 * realistically into their surroundings".
 *
 * Lava used to be an instanced quad per lava tile, each a flat orange square with
 * a rock texture. That is a grid of sharp squares by construction: the seams
 * between the quads were the tile boundaries, and the edges were cell edges.
 *
 * It is now one continuous sheet over the whole map, shaped by a feathered,
 * noise-warped coverage mask, with a molten-crust shader evaluated in world space
 * and a dark basalt rim underneath the shore.
 */

/** jsdom has no 2D canvas: hand the mask builder a minimal, recording context. */
function stubCanvas2d(): void {
  const gradient = { addColorStop: () => undefined };
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    const canvas = this;
    return new Proxy(
      {
        canvas,
        createLinearGradient: () => gradient,
        getImageData: (_x: number, _y: number, width: number, height: number) => ({
          data: new Uint8ClampedArray(width * height * 4),
          width,
          height
        }),
        createImageData: (width: number, height: number) => ({
          data: new Uint8ClampedArray(width * height * 4),
          width,
          height
        })
      } as Record<string, unknown>,
      {
        get(target, property) {
          if (property in target) return target[property as string];
          return () => undefined;
        },
        set(target, property, value) {
          target[property as string] = value;
          return true;
        }
      }
    );
  } as never;
}

function lavaTilesOf(map: ReturnType<typeof createMap>): { x: number; y: number }[] {
  const tiles: { x: number; y: number }[] = [];
  for (let y = 0; y < map.height; y += 1) {
    for (let x = 0; x < map.width; x += 1) {
      if (map.terrain[y * map.width + x] === TERRAIN_LAVA) tiles.push({ x, y });
    }
  }
  return tiles;
}

function compile(material: THREE.Material, marker: string) {
  const shader = {
    uniforms: {} as Record<string, { value: unknown }>,
    vertexShader: "#include <common>\n#include <project_vertex>",
    fragmentShader: `#include <common>\n#include <${marker}>`
  };
  (material as THREE.MeshBasicMaterial).onBeforeCompile!(shader as never, null as never);
  return shader;
}

describe("lava field", () => {
  it("is one continuous sheet, not a quad per lava cell", () => {
    stubCanvas2d();
    const map = createMap(20261205, "ember-hollow");
    const tiles = lavaTilesOf(map);
    expect(tiles.length).toBeGreaterThan(20);
    const field = createLavaField(map, tiles)!;
    expect(field).not.toBeNull();
    try {
      let meshes = 0;
      field.mesh.traverse((object) => {
        if ((object as THREE.Mesh).isMesh) meshes += 1;
      });
      // A sheet plus its rim. An instanced mesh with one instance per tile is
      // exactly what produced the grid of squares.
      expect(meshes).toBe(2);
      field.mesh.traverse((object) => {
        expect((object as THREE.InstancedMesh).isInstancedMesh).not.toBe(true);
      });
    } finally {
      field.mesh.traverse((object) => {
        const mesh = object as THREE.Mesh;
        mesh.geometry?.dispose();
        const material = mesh.material as THREE.Material | undefined;
        material?.dispose();
      });
    }
  });

  it("feathers the shore instead of cutting it on tile edges", () => {
    // A hard-edged rectangle of coverage — the shape an instanced per-tile quad
    // produced — blurred and then warped into an irregular shore.
    const width = 96;
    const height = 96;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const offset = (y * width + x) * 4;
        // Blurred edge: a gentle ramp over 6 pixels instead of a step.
        const edge = Math.min(x - 30, 66 - x, y - 30, 66 - y);
        const value = Math.max(0, Math.min(255, Math.round((edge / 6) * 255)));
        data[offset] = value;
        data[offset + 1] = value;
        data[offset + 2] = value;
        data[offset + 3] = 255;
      }
    }
    const before = new Uint8ClampedArray(data);

    featherLavaMask(data, width, height);

    const at = (x: number, y: number) => data[(y * width + x) * 4];

    // The body of the field stays fully opaque: thinning it punched pinholes
    // through the molten surface.
    for (let y = 44; y < 52; y += 1) {
      for (let x = 44; x < 52; x += 1) expect(at(x, y)).toBe(255);
    }
    // The shore is displaced, and displaced by different amounts along the same
    // straight edge — that is what stops it reading as a cell boundary.
    const topEdge = [38, 42, 46, 50, 54, 58].map((x) => at(x, 33));
    expect(new Set(topEdge).size).toBeGreaterThan(3);
    let moved = 0;
    for (let index = 0; index < data.length; index += 4) {
      if (data[index] !== before[index]) moved += 1;
    }
    expect(moved).toBeGreaterThan(100);
    // Still opaque greyscale, because alphaMap reads luminance.
    for (let index = 0; index < data.length; index += 4) {
      expect(data[index + 3]).toBe(255);
      expect(data[index]).toBe(data[index + 1]);
    }
  });

  it("draws the molten crust as plates with glowing seams, in world space", () => {
    stubCanvas2d();
    const map = createMap(20261205, "ember-hollow");
    const tiles = lavaTilesOf(map);
    const field = createLavaField(map, tiles)!;
    const sheet = field.mesh.children[1] as THREE.Mesh;
    const material = sheet.material as THREE.MeshBasicMaterial;
    const shader = compile(material, "color_fragment");
    const fragment = shader.fragmentShader;

    // World-space coordinates: tile-local UVs would put a seam on every cell
    // boundary, which is the bug this replaces.
    expect(fragment).toContain("vLavaWorld.xz");
    expect(shader.vertexShader).toContain("modelMatrix * vec4(transformed, 1.0)");
    // The crust: a ridged noise field, a dark cooled colour and a hot seam.
    expect(fragment).toContain("2.0 - 1.0");
    expect(fragment).toContain("smoothstep(0.25, 0.80, plates)");
    expect(fragment).toMatch(/pow\(clamp\(seams, 0\.0, 1\.0\), \d+\.\d\)/);
    // The base colour is white and the shader *overwrites* it: multiplying a
    // computed molten colour by a dark material colour gave brown mud instead of
    // lava.
    expect((sheet.material as THREE.MeshBasicMaterial).color.getHex()).toBe(0xffffff);
    expect(fragment).toContain("diffuseColor.rgb = colour");
    expect(fragment).not.toContain("diffuseColor.rgb *=");
    // And it moves: a static pattern would read as printed rock.
    expect(fragment).toContain("uLavaTime");
    expect(shader.uniforms.uLavaTime).toBeDefined();
    // No backticks leaked out of the template literal, which would be a GLSL
    // syntax error at compile time and a black lake at runtime.
    expect(fragment).not.toContain("`");
  });

  it("advances its clock", () => {
    stubCanvas2d();
    const map = createMap(20261205, "ember-hollow");
    const tiles = lavaTilesOf(map);
    const field = createLavaField(map, tiles)!;
    const sheet = field.mesh.children[1] as THREE.Mesh;
    const shader = compile(sheet.material as THREE.Material, "color_fragment");
    field.update(0.5);
    expect((shader.uniforms.uLavaTime.value as number)).toBeCloseTo(0.5, 5);
    field.update(0.25);
    expect((shader.uniforms.uLavaTime.value as number)).toBeCloseTo(0.75, 5);
  });

  it("keeps volcanic rock, not grass, against the lava", () => {
    // The map generator is supposed to ring a caldera in rock. If grass touched
    // the lava directly, no amount of feathering would stop the edge from
    // looking pasted on.
    const map = createMap(20261205, "ember-hollow");
    let touching = 0;
    for (let y = 1; y < map.height - 1; y += 1) {
      for (let x = 1; x < map.width - 1; x += 1) {
        if (map.terrain[y * map.width + x] !== TERRAIN_GROUND) continue;
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1]
        ] as const) {
          if (map.terrain[(y + dy) * map.width + (x + dx)] === TERRAIN_LAVA) {
            touching += 1;
            break;
          }
        }
      }
    }
    expect(touching).toBe(0);
  });

  it("builds nothing for a map without lava", () => {
    stubCanvas2d();
    const map = createMap(20261205, "dust-basin");
    expect(lavaTilesOf(map)).toHaveLength(0);
    // The terrain builder only calls this when there are lava tiles; the guard
    // keeps a stray call from producing an empty, invisible sheet.
    expect(createLavaField(map, [])).toBeNull();
    void TERRAIN_ROCK;
  });
});
