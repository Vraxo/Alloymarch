# Testing

What is tested, how, and where the deliberate gaps are.

```bash
npm test              # the suite: 335 tests, ~66 s
npm run test:watch    # the same, on change
npm run test:coverage # measure coverage and check the simulation gate
npm run test:multiplayer  # real WebSocket end-to-end smoke test
npm run test:architecture # layer and determinism guard
npm run check         # everything above plus typecheck and build
```

## The gate

One coverage threshold is enforced, and only one:

| Scope | Statements | Branches | Functions |
| --- | --- | --- | --- |
| `src/game/` (the simulation) | **85%** | **80%** | **80%** |

Currently **89.1% / 85.1% / 87.4%**, so there is a few points of headroom.

It is scoped there because a simulation bug is the one kind this game cannot
recover from: two machines running the same seed and command log must reach the
same state, and a disagreement is a desync that cannot be repaired after the
fact. Coverage is a weak proxy for correctness, but it is a decent proxy for
"nobody has ever run this code path".

Nothing else is gated. Gating `src/battle` would push people towards brittle
jsdom and WebGL mocks that assert plumbing rather than behaviour, and the honest
ceiling for that layer is around 70% — see below.

### Why not `vitest --coverage`'s thresholds

They do not work in this setup. The worker's coverage config is cut down to
`reportsDirectory`, `provider`, `enabled` and `htmlReporter` before it reaches
the provider, so `coverage.thresholds` is dropped without a warning. This was
verified rather than assumed: a threshold of **100%** passed a run at **22%**
coverage and exited **0**.

A gate that cannot fail is worse than no gate, because it looks like one. So the
thresholds live in `scripts/check-coverage.mjs`, which reads the JSON report and
does the comparison itself — and `tests/unit/coverageGate.test.ts` exercises its
failure path against a synthetic report, because a gate whose failure has never
been seen is decoration. If a future Vitest fixes this, the script can go; until
then, do not move the numbers back into `vitest.config.ts`.

## Where the coverage is

As of the last measurement (335 tests):

| Scope | Statements | Branches | Note |
| --- | --- | --- | --- |
| `src/game` | 89.1% | 85.1% | Gated |
| `src/content` | 100% | 91.7% | Data tables |
| `src/perf` | 94.4% | 98.2% | Pure statistics |
| `src/app` | 72.2% | 80.9% | Screens, DOM |
| `src/battle` | 67.6% | 70.8% | Renderer, HUD, input |
| `src/audio` | 24.8% | 90.9% | WebAudio |
| `server/` | 49.4% | 49.0% | Sockets, static files |

The uncovered mass is concentrated in four files, and it is not an accident:
`battleScene.ts` (1075 uncovered blocks), `hud.ts` (350), `input.ts` (285) and
`battleController.ts` (231). They need a GPU or a live pointer to mean anything.
Covering them further would mostly test mocks.

## What is tested beyond line coverage

- **Determinism** (`tests/unit/determinism.test.ts`): a match is recorded as a
  seed plus a command log, replayed into a fresh match, and `hashMatch` must
  agree. The fixture is held to having actually fought — units on the field,
  orders issued, casualties taken — because a replay of a match where nothing
  moves passes whether or not the simulation is deterministic. The hash itself is
  tested to *diverge* on health, position, credits, queues, projectiles and tick.
- **Architecture** (`scripts/check-architecture.mjs`): the simulation cannot
  import Three.js, the DOM, WebSockets or Node built-ins; the server cannot import
  the browser layer; `src` cannot import `bench/`.
- **Frame capture** (`tests/unit/frameCapture.test.ts`, `captureSession.test.ts`):
  the statistics, the URL gate and the phase runner, without a browser.
- **Benchmark harness** (`tests/unit/benchHarness.test.ts`): fixtures are the size
  the documentation claims, which is what makes the benchmark numbers mean
  anything.

## Known gaps

- **Desync reporting is not wired into the client.** `hashMatch` is tested and
  correct, but nothing calls it at runtime, so a desync would be felt as a
  divergence rather than reported. This is the largest correctness gap in the
  project.
- **`server/` is the weakest measured layer.** `scripts/multiplayer-smoke-test.ts`
  exercises it but runs outside vitest, so the reported number does not count it.
  Moving that into the suite is the cheapest coverage win available.
- **Nothing asserts on the GPU.** Frame pacing is an in-app capture, not a test;
  see `bench/browser/README.md`.
