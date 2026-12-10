/**
 * Scene CPU benchmarks.
 *
 * Everything here is main-thread work the renderer does *around* the GPU: the
 * fog mask repaint, model construction, click targets, the water twins, and the
 * lava mask shaping. None of it needs a WebGL context, which is the point — this
 * file runs in Node in CI, and the GPU itself is measured by the in-app capture
 * instead (see `bench/README.md`).
 */
import { describe, bench } from "vitest";
import * as THREE from "three";
import { createView } from "../src/battle/viewState";
import { createFogField } from "../src/battle/render3d/fogField";
import { createBuildingModel, createUnitModel, paletteForCommander } from "../src/battle/render3d/models";
import { featherLavaMask } from "../src/battle/render3d/lavaField";
import { blurMask } from "../src/battle/render3d/terrain";
import { waterHeightAt, waterSlopeAt } from "../src/battle/render3d/waterTexture";
import { createMap } from "../src/game/map";
import type { BuildingKind, UnitKind } from "../src/game/types";
import { FIXTURE_SEED, sink } from "./fixtures";

const OPTIONS = { time: 1500, warmupTime: 400 } as const;

/* ------------------------------------------------------------------ */
/* Fog of war                                                          */
/* ------------------------------------------------------------------ */

/**
 * The mask repaint is the only per-frame CPU work the fog bank does: it eases
 * every tile toward its target coverage and marks a ~10 KB texture dirty. It was
 * once the most expensive thing on the frame — a canvas repaint at four pixels
 * per tile — and it is kept honest here.
 *
 * `sync` repaints only when the cadence or a dirty flag says so, so both paths
 * are measured: the repaint itself (forced every call) and the steady frame that
 * returns at the early-out without touching a pixel.
 */
describe("fog", () => {
  const map = createMap(FIXTURE_SEED, "dust-basin");
  const view = createView(map, 0, 0);
  // A mid-match view: seen within six tiles, explored out to eleven, dark beyond.
  view.visible.fill(0);
  view.explored.fill(0);
  for (let y = 0; y < map.height; y += 1) {
    for (let x = 0; x < map.width; x += 1) {
      const distance = Math.hypot(x - 20, y - 20);
      if (distance < 6) {
        view.visible[y * map.width + x] = 2;
        view.explored[y * map.width + x] = 1;
      } else if (distance < 11) {
        view.explored[y * map.width + x] = 1;
      }
    }
  }

  const field = createFogField(map);
  bench(
    "FogField.sync — repaint (vision dirty every call)",
    () => {
      view.fogDirty = true;
      field.sync(view, 1 / 60);
      sink.value = view.visible.length;
    },
    OPTIONS
  );

  bench(
    "FogField.sync — steady frame, nothing changed (early-out)",
    () => {
      field.sync(view, 1 / 60);
      sink.value = view.fogDirty ? 1 : 0;
    },
    OPTIONS
  );
});

/* ------------------------------------------------------------------ */
/* Model construction                                                  */
/* ------------------------------------------------------------------ */

/**
 * `createUnitModel`/`createBuildingModel` run once per entity spawn and again on
 * every model rebuild. They are pure geometry work — no upload — so they are
 * measurable here, and a regression in them shows up as a stutter when an army
 * is produced rather than as a steady frame cost.
 */
describe("models", () => {
  const palette = paletteForCommander(0, 0);

  for (const kind of ["tank", "hover-tank", "heavy-tank", "artillery", "gunship"] as UnitKind[]) {
    bench(
      `createUnitModel — ${kind}`,
      () => {
        sink.value = createUnitModel(kind, palette).children.length;
      },
      OPTIONS
    );
  }

  for (const kind of ["command-center", "land-factory", "turret"] as BuildingKind[]) {
    bench(
      `createBuildingModel — ${kind}`,
      () => {
        sink.value = createBuildingModel(kind, palette).children.length;
      },
      OPTIONS
    );
  }

  // What "build an army" actually costs: 120 models, one each, as the scene does
  // when a large production queue completes.
  bench(
    "createUnitModel — 120-model army (mixed roster)",
    () => {
      const kinds: UnitKind[] = ["tank", "hover-tank", "heavy-tank", "artillery", "scout", "gunship"];
      let meshes = 0;
      for (let index = 0; index < 120; index += 1) {
        meshes += createUnitModel(kinds[index % kinds.length], palette).children.length;
      }
      sink.value = meshes;
    },
    OPTIONS
  );
});

/* ------------------------------------------------------------------ */
/* Picking                                                             */
/* ------------------------------------------------------------------ */

/**
 * A click used to be a rectangle test against a guessed box per entity. It is
 * now a ray against the real meshes — correct, but it costs an
 * `updateMatrixWorld` plus a traversal of every click target's children.
 *
 * The first row does that whole sequence for one click over 200 units, which is
 * the realistic worst case in a large engagement; the second row warms the
 * matrices, to separate traversal from the matrix write.
 */
describe("picking", () => {
  const palette = paletteForCommander(0, 0);
  const scene = new THREE.Scene();
  const groups: THREE.Group[] = [];
  const kinds: UnitKind[] = ["tank", "hover-tank", "heavy-tank", "artillery", "scout"];

  for (let index = 0; index < 200; index += 1) {
    const group = createUnitModel(kinds[index % kinds.length], palette);
    group.position.set((index % 20) * 260 - 2600, 0, Math.floor(index / 20) * 260 - 1300);
    scene.add(group);
    groups.push(group);
  }

  const raycaster = new THREE.Raycaster();
  raycaster.set(new THREE.Vector3(0, 3000, 0), new THREE.Vector3(0.2, -1, 0.35).normalize());

  bench(
    "click target — updateMatrixWorld + raycast, 200 models",
    () => {
      scene.updateMatrixWorld();
      sink.value = raycaster.intersectObjects(groups, true).length;
    },
    OPTIONS
  );

  bench(
    "click target — raycast only, matrices warm, 200 models",
    () => {
      sink.value = raycaster.intersectObjects(groups, true).length;
    },
    OPTIONS
  );
});

/* ------------------------------------------------------------------ */
/* Water                                                               */
/* ------------------------------------------------------------------ */

/**
 * The CPU twins exist so the wave field can be asserted in Node; the GPU runs
 * the same arithmetic in parallel. Their cost is a useful bound on what the
 * shader does per pixel, and a change that adds a seventeenth wave or a second
 * `sin` per wave shows up here first.
 */
describe("water", () => {
  bench(
    "waterHeightAt — 100k samples (full spectrum)",
    () => {
      let sum = 0;
      for (let index = 0; index < 100_000; index += 1) {
        sum += waterHeightAt((index % 1000) * 1.2, Math.floor(index / 1000) * 1.2, 3.5);
      }
      sink.value = sum;
    },
    OPTIONS
  );

  bench(
    "waterSlopeAt — 100k samples (all waves, for the normal)",
    () => {
      let sum = 0;
      for (let index = 0; index < 100_000; index += 1) {
        const slope = waterSlopeAt((index % 1000) * 1.2, Math.floor(index / 1000) * 1.2, 3.5);
        sum += slope.x + slope.z;
      }
      sink.value = sum;
    },
    OPTIONS
  );
});

/* ------------------------------------------------------------------ */
/* Lava                                                                */
/* ------------------------------------------------------------------ */

/**
 * The lava mask is rasterised once per map at 16 px per tile, then feathered and
 * blurred by hand-written pixel loops. On the 56×44 map that is 896×704 pixels,
 * built six times here so a per-map load hitch is visible rather than buried.
 *
 * The blur is the generic helper the shore feathering shares with the grass
 * mask, so it is measured separately: it is reused, and worth knowing the cost
 * of on its own.
 */
describe("lava", () => {
  // 16 px per tile, matching the rasteriser's own resolution.
  const TILES = 24;
  const RESOLUTION = 16;
  const width = TILES * RESOLUTION;
  const height = TILES * RESOLUTION;

  const stripe = (): Uint8ClampedArray => {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const offset = (y * width + x) * 4;
        // A solid core with a ragged edge: the shape the feathering exists for.
        const inside = x > 40 && x < width - 40 && y > 40 && y < height - 40;
        const value = inside ? 255 : x % 17 < 8 ? 120 : 0;
        data[offset] = value;
        data[offset + 1] = value;
        data[offset + 2] = value;
        data[offset + 3] = 255;
      }
    }
    return data;
  };

  const mask = stripe();
  bench(
    `featherLavaMask — ${width}×${height} (${TILES}×${TILES} tiles at 16 px)`,
    () => {
      mask.set(stripe());
      featherLavaMask(mask, width, height);
      sink.value = mask[0] + mask[mask.length - 4];
    },
    OPTIONS
  );

  const blurSource = stripe();
  bench(
    "blurMask — radius 9, two passes over the same mask",
    () => {
      blurMask(blurSource, width, height, 9, 2);
      sink.value = blurSource[0] + blurSource[blurSource.length - 4];
    },
    OPTIONS
  );
});
