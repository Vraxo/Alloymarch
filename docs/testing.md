# Testing

What is tested, how, and where the deliberate gaps are.

```bash
npm test              # the suite: 459 tests, ~66 s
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

Currently **89.1% / 85.2% / 87.4%**, so there is a few points of headroom.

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

As of the last measurement (459 tests):

| Scope | Statements | Branches | Note |
| --- | --- | --- | --- |
| `src/game` | 89.1% | 85.1% | Gated |
| `src/content` | 100% | 91.7% | Data tables |
| `src/perf` | 94.4% | 98.2% | Pure statistics |
| `src/app` | 73.1% | 81.4% | Screens, DOM |
| `src/multiplayer` | 67.5% | 76.4% | Wire protocol, browser client |
| `src/battle` | 67.6% | 70.8% | Renderer, HUD, input |
| `src/audio` | 99.4% | 95.6% | WebAudio, fake graph |
| `server/` | 90.8% | 85.3% | Sockets, static files |

The uncovered mass is concentrated in four files, and it is not an accident:
`battleScene.ts`, `hud.ts`, `input.ts` and `battleController.ts`. They need a GPU
or a live pointer to mean anything. Covering them further would mostly test mocks.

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
- **Audio** (`tests/unit/gameAudio.test.ts`): WebAudio has no jsdom
  implementation, so these drive a fake graph that refuses connections to
  anything that is not a node. They pin the decisions rather than the sound —
  what is scheduled, how loud, panned where, and what is suppressed: the mute
  and volume gates, a per-sound rate limiter (a hundred projectiles must not
  become a hundred voices), pan clamping, effect-to-sound mapping, and that every
  source started is also stopped, so nothing leaks a voice.
- **HUD per-frame cost** (`tests/unit/hudFrameCost.test.ts`): counts work rather
  than timing it, because a wall-clock assertion on a shared machine is flaky.
  The minimap used to allocate a `<canvas>` per frame (~60/s) and the overlay
  forced a layout flush per frame; both are now pinned at zero, and the tests
  were checked against the original code where each counts 60.
- **Benchmark harness** (`tests/unit/benchHarness.test.ts`): fixtures are the size
  the documentation claims, which is what makes the benchmark numbers mean
  anything.

## The server

`tests/unit/matchServer.test.ts` drives `MatchServer` in-process with fake
clients — no socket, no port. That matters because the interesting server
behaviour is *refusal*, and a client's own code never exercises refusing itself:
a commander claiming another player's id, a guest rearranging the lobby, an
unknown fog mode, a command flood, a resume token from a match that is gone.
`tick(now)` takes its clock as an argument, so a 75-second reconnection timeout
is tested by advancing a number.

`tests/unit/serverHttp.test.ts` uses raw sockets against a real server, because
two of its cases need a request line a browser would normalise away. Both were
live bugs:

- **Path traversal.** The static handler checked `candidate.startsWith(root)`.
  With the bundle in `dist`, `GET /..%2fdist-secrets%2fsecret.txt` resolved into
  a sibling directory and was served with `200 OK`, because `dist-secrets` begins
  with `dist`. Containment is now checked on a path boundary.
- **Remote crash.** `decodeURIComponent` was called unguarded; `GET /%E0%A4%A`
  threw out of the request handler and the process exited, taking every live
  match with it. One unauthenticated request. It now returns `400`.

The tests were checked against the *original* code to confirm they fail there —
a security test that only ever passes is not evidence of anything.

### Wall-clock races

A few interactions are gated on elapsed time — the 360 ms double-click window is
the main one. Tests for those **must drive `performance.now()` themselves**.
The double-click test used to read the real clock and pass on a quiet machine;
under CPU contention the second click landed outside the window and it failed.
It reproduced 3 out of 3 with the cores saturated, which is roughly a loaded CI
runner. Both the positive and negative case are now pinned to a test-owned clock.

## Known gaps

- **Desync reporting is not wired into the client.** `hashMatch` is tested and
  correct, but nothing calls it at runtime, so a desync would be felt as a
  divergence rather than reported. This is the largest correctness gap in the
  project.
- **`scripts/multiplayer-smoke-test.ts` still duplicates some of the server
  suite** over a real socket. It is worth keeping for the end-to-end handshake,
  but the in-process tests are the ones that pin behaviour.
- **Nothing asserts on the GPU.** Frame pacing is an in-app capture, not a test;
  see `bench/browser/README.md`.
