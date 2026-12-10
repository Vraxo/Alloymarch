# Browser frame capture

Frame-time capture for a real match in a real browser. It complements the
Node-side suite in [`bench/`](../README.md), which measures CPU work only: this
records what the player actually experiences — how long our work takes inside a
frame, how often frames miss vsync, and how the worst ones compare to the rest.

Like `npm run bench`, captures are **informational**: no thresholds, no CI
gating. Absolute numbers depend on the machine, the browser, the window size and
the GPU, so compare runs taken on the same setup.

## Running a capture

The harness is URL-gated and absent from normal play: `main.ts` imports it
dynamically only when the flag is present, so it ships as a separate chunk
(~3.4 kB gzip) that a normal session never fetches.

```bash
npm run dev          # or: npm run build && npm run preview
```

Then open the game with one of:

| URL | Behaviour |
| --- | --- |
| `http://localhost:5173/?perfCapture=scripted` | Starts a fixed skirmish and records four phases, 6 s each, then prints the report and returns to the menu. |
| `http://localhost:5173/?perfCapture=scripted:10` | The same, with 10 s per phase (allowed range 2–60). |
| `http://localhost:5173/?perfCapture=manual` | Records while you play. Press **F8** to finish. |

The capture starts its own battle — you do not need to go through the menu. The
config is fixed (`ashwater-delta`, seed 20261205, normal AI, 3500 credits) so two
runs measure the same terrain.

The report is printed to the console as a table. A scripted run also resolves
`window.__alloymarchPerf.whenDone`, so it can be awaited from devtools:

```js
await window.__alloymarchPerf.whenDone
window.__alloymarchPerf.report()
```

## What the scripted phases do

Each phase is set up once and then left alone for its duration. The point is a
steady state, not a transition, so the numbers describe a scene rather than a
one-frame hiccup.

1. **`spawn-idle`** — camera on your command centre, the field as a match opens.
   Baseline: terrain, grass, water or lava, fog, a handful of models.
2. **`action`** — two hundred units placed on open ground and ordered across the
   map, camera pulled out over the middle. A full draw list in motion.
3. **`map-overview`** — the whole map zoomed out, so every tile, both lakes or
   calderas and the fog skirt are in frame. Fill-rate bound.
4. **`close-up`** — one unit filling the frame. The most expensive pixels per
   draw call, where shading and overdraw show up.

Manual runs have no phases of their own; they record under `manual` until F8.

## Reading a report

| Column | Meaning |
| --- | --- |
| `frames` | Frames recorded in the phase |
| `fps` | Effective rate over the phase, from the interval between frame starts |
| `mean ms`, `p95 ms`, `p99 ms`, `max ms` | How long **our work** took inside each frame |
| `over budget %` | Frames whose work exceeded the budget (16.7 ms by default) |
| `dropped %` | Frames that arrived more than 1.5× a refresh interval after the previous one |

`mean ms` is the honest measure of how much of the frame the game costs.
`dropped %` is the one a player feels: it counts frames the browser pushed out
because the previous one overran. The two can disagree — work can be cheap per
frame but uneven, which reads as stutter without showing up in `mean ms`.

Two details worth knowing:

- **A phase change is not a drop.** Setup between phases (spawning two hundred
  units, moving the camera) leaves a long gap before the new phase's first frame.
  The capture resets pacing at a phase boundary, so that gap is not charged to
  the phase that follows it.
- **The report says when the frame-time watcher would have fired.** If a full
  120-frame window averaged over 30 ms, the capture notes it, because that is the
  point where a real session drops the fog repaint to a quarter rate. A capture
  that reports pressure and a smooth `mean ms` means the cost is spiky rather
  than sustained.

## Running it in CI

The capture also runs headlessly, so nobody has to hold a keyboard:

```bash
npm run build
npx playwright install --with-deps chromium
npm run bench:browser                       # or -- --seconds 10
```

That is what the Benchmarks workflow does. It runs in two halves, because they
answer different questions:

| Job | What | Where the result goes |
| --- | --- | --- |
| **CPU benchmarks** | `npm run bench:json` | Run summary + `bench-cpu` artifact |
| **Frame capture** | Headless Chromium at `?perfCapture=scripted` | Run summary + `bench-browser` artifact |

Trigger it either way:

- **Actions → Benchmarks → Run workflow** (`workflow_dispatch`), with a phase
  length and a switch to skip the browser job.
- **Add the `bench` label to a pull request.** That is the only pull-request
  trigger; it is not run on every push.

Both tables land in the run's **Summary** page, which is the point: an artifact
expires in 30 days, a comment on a PR does not.

**Read the renderer line.** A GitHub runner has no GPU, so the browser job
reports something like `SwiftShader` — a software rasteriser. Those numbers are
CPU-side frame cost on that runner: useful for comparing two commits, and
**not** a prediction of what a player's machine does. If the log reports a real
renderer, the number is closer to what you would see locally.

`node scripts/bench-summary.mjs <results.json> --kind cpu|browser` renders
either artifact as Markdown, and is what the workflow calls. It is also the way
to turn a downloaded artifact into a table without opening a browser.

## What this cannot tell you

- **Where the time went.** A browser gives no honest CPU/GPU split without timer
  queries, and three.js does not request them. `p99` without attribution is still
  worth having, but if a number is bad the next step is Chrome's own profiler, or
  the Node suites if the suspicion is simulation or scene CPU.
- **Whether the GPU is the limit.** Use the browser's GPU profiler for that. This
  harness measures the gap between our work and the frame the player sees.
- **Anything reproducible across machines.** A capture is a measurement of one
  machine at one window size. It is a tool for "did this change make my game
  better or worse on my laptop", not a benchmark to compare in a table.
