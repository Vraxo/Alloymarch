# Benchmarks

Node-side microbenchmarks for the CPU-heavy parts of Alloymarch: the simulation
tick and the main-thread scene work the renderer does around the GPU. They run on
deterministic fixtures — fixed seed, fixed roster, fixed map — so two runs on the
same machine are directly comparable.

They intentionally measure **CPU work only**. There is no renderer, no GPU upload
and no browser here; frame pacing is what the in-app capture is for — see
[`browser/README.md`](browser/README.md). See [Scope limits](#scope-limits).

## Running

```bash
npm run bench                              # human-readable table
npm run bench:json                         # also writes bench-results/bench.json
npx vitest bench bench/sim.bench.ts        # a single suite
npx vitest bench                           # watch mode, re-runs on change
```

Vitest's benchmark mode is built on tinybench and prints `hz`, `mean`, `p99` and
`rme` (relative margin of error) per benchmark. `tsc --noEmit` typechecks
`bench/` along with `src/` and `tests/`, so a benchmark that stops compiling
fails `npm run check` — the same guarantee the tests have. Benchmarks are **not**
part of `npm run check`: a wall-clock number depends on the machine, so it can
inform a change but never gate one.

`bench-results/` is git-ignored. The Benchmarks workflow is dispatched by hand
(or started by adding a `bench` label to a pull request) and writes both tables
to the run's Summary page as well as uploading the JSON as an artifact; routine
CI does not run benchmarks. The same workflow runs the headless browser capture
— see [`browser/README.md`](browser/README.md).

## What is measured

### `sim.bench.ts` — the simulation

| Benchmark | Exercises |
| --- | --- |
| `stepMatch` — two-bot skirmish at 10 min | A real state produced by two AI commanders: bases, economy, live orders |
| `stepMatch` — fresh match | The cheap end: two bases, six units |
| `stepMatch` — skirmish + 100/300/600 idle units | Per-entity scaling, **synthetic** headroom rather than a state play produces |
| `thinkAndEnqueue` — easy/normal/hard, full sweep | One commander's whole decision pass, with the think gate forced open |
| `thinkAndEnqueue` — skirmish + 400 idle units | How the sweep grows with army size |
| `thinkAndEnqueue` — throttled tick | The gate alone, for scale |
| `rebuildNavGrid` | The full passable-tile + building-footprint rebuild |
| `requestPath` — cold vs warm cache | 40 ground units ordered to the far corner; the second row is the same orders with the path cache warm |
| `findPath` | One long corner-to-corner route, cache cleared |
| `computeTeamVisibility` | Team sight grid from mid-match units |
| `createSnapshot` / `JSON.stringify` | Building one snapshot, and putting it on the wire (15 Hz, per viewer) |
| `createMap` | Full 56×44 generation including pools, rocks and spawns |
| `applySeparation` | Crowd separation over a large synthetic army |
| `openTiles` / `buildArmy` | Fixture-scale spawning work |

### `scene.bench.ts` — main-thread scene work

| Benchmark | Exercises |
| --- | --- |
| `FogField.sync` — repaint | The mask easing and the dirty texture, forced on every call |
| `FogField.sync` — steady frame | The cadence early-out: what most frames actually pay |
| `createUnitModel` / `createBuildingModel` | One model, per kind — the cost of a spawn or a rebuild |
| `createUnitModel` — 120-model army | A large production queue completing at once |
| click target — `updateMatrixWorld` + raycast, 200 models | One click against a full army, as the scene does it |
| click target — raycast only | The same, matrices warm: traversal separated from the matrix write |
| `waterHeightAt` / `waterSlopeAt` | 100k samples of the CPU twins that the wave shader mirrors |
| `featherLavaMask` | Shaping a 384×384 lava mask (24×24 tiles at 16 px) |
| `blurMask` | The shared radius-9, two-pass blur behind both masks |

Fixtures are built at module scope, never inside a `bench()` body, so setup cost
is not measured. Every benchmark writes its result to a shared `sink` object, so
nothing can be optimised away. Where a benchmark needs to reset state between
iterations — a cleared path cache, a truncated entity list — the reset is part of
the measured loop and is called out in a comment; in every case it is an order of
magnitude cheaper than the work being measured.

## Reference numbers

Indicative only — measured on the Linux development container, Node 22. Absolute
values vary by CPU; treat them as ratios and a sanity check, not a target.

| Benchmark | mean |
| --- | --- |
| `stepMatch` — two-bot skirmish at 10 min | ~0.10–0.12 ms |
| `stepMatch` — skirmish + 600 idle units | ~2.0–2.1 ms |
| `thinkAndEnqueue` — full sweep, mid-match | ~0.019 ms |
| `thinkAndEnqueue` — full sweep, + 400 units | ~0.29–0.32 ms |
| `requestPath` — 40 units, cold cache | ~2.2–2.4 ms |
| `requestPath` — same orders, warm cache | ~0.006–0.007 ms |
| `createMap` | ~6.5 ms |
| `FogField.sync` — repaint | ~0.018 ms |
| `FogField.sync` — steady frame | ~0.003 ms |
| click target — 200 models, cold matrices | ~0.55 ms |
| click target — 200 models, warm matrices | ~0.19 ms |
| `featherLavaMask` — 384×384 | ~3.6–4.0 ms |

## Findings

The suite has already earned its keep on its first run, and one of the rows is
the reason several others exist.

- **Bots fight a small war.** Fifteen minutes of headless skirmish peaks around
  **60 entities**; ten minutes is about **20**. That is the honest reading of the
  game today, and it is why the big scaling rows are labelled synthetic. It also
  means the entire tick costs ~0.12 ms against a 33 ms budget: simulation is not
  where the frame goes.
- **The AI think gate is not the AI.** `botCommands` returns early while
  `state.time < bot.nextThinkAt`, which is most ticks, so benchmarking a fresh
  controller measured the gate — it reported ~9.4 million "thinks" per second.
  The real full sweep is ~0.018 ms, and it is ~0.29 ms with 400 extra units on
  the field. The gate itself is ~0.0001 ms, kept as a row so the difference is
  never mistaken for the other.
- **Pathing is a cold-cache problem.** 40 units ordered to the same far corner
  cost ~2.2 ms with the cache cleared per unit and ~0.006 ms warm, a factor of
  about **400**. One long route on its own is ~0.76 ms. A group move is cheap
  after its first member; 40 separate clicks across the map are not.
- **The fog repaint is no longer the frame.** It is ~0.018 ms per repaint
  (0.05% of a 33 ms budget) and ~0.003 ms on the frames that early-out. When it
  was a canvas repaint at four pixels per tile it was the most expensive thing in
  the frame; the shader rewrite moved that work to the GPU and left the CPU with
  a small array ease.
- **A click is dominated by matrix updates, not by the ray.** 200 models cost
  ~0.55 ms with `updateMatrixWorld` in the loop and ~0.19 ms without, so roughly
  two thirds of the click cost is refreshing transforms a render has usually just
  refreshed already. It is still a fraction of a millisecond, so this is a note
  rather than a bug.
- **Lava and grass masks cost milliseconds, once.** `featherLavaMask` is ~3.6 ms
  and the shared blur ~2.6 ms on a mask larger than any single preset produces.
  This is load-time work, not per-frame — worth knowing, not worth optimising
  unless map load becomes a complaint.

What is still open:

- **The GPU is measured by the browser capture, not here.** Draw calls, overdraw
  and shader cost need a real device: open the game with `?perfCapture=scripted`
  and read [`browser/README.md`](browser/README.md). Everything in this file
  stops at the CPU boundary.
- **`requestPath` cold is the largest single cost in the sim**, at ~2.2 ms for
  40 units, and it happens on the frame a move order lands. Under the 33 ms
  budget, but it is the first thing to look at if large group moves stutter.

## Scope limits

- **Node CPU time only.** No WebGL context is created, no texture is uploaded,
  and no browser frame is measured. Anything the GPU does — water waves, lava
  shaders, fog vapour, shadows — is invisible here, apart from the CPU-side twins
  whose cost is a bound, not the real number.
- **jsdom is never used.** `bench/**` runs in the `node` environment via the
  `benchmark.include` glob in `vitest.config.ts`. The files that construct three.js
  objects directly (models, raycaster, `DataTexture`) work without a DOM.
- **No thresholds.** Nothing here fails a build. A regression shows up as a ratio
  against a saved `bench.json` and a human deciding whether it matters.
- **No frame timing.** The tick and the scene work are measured in isolation;
  how they interleave in a real frame is the browser capture's job. The two
  report different things on purpose, and neither should be read as the other.
