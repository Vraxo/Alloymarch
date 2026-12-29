# Testing

What is tested, how, and where the deliberate gaps are.

```bash
npm test                  # the suite: 475 tests, ~55 s
npm run test:watch        # the same, on change
npm run test:coverage     # measure coverage and check the simulation gate
npm run test:multiplayer  # real WebSocket end-to-end smoke test
npm run test:browser      # the built bundle in headless Chromium
npm run test:soak         # 15 simulated minutes, 2v2, invariant checks
npm run mutate            # mutation score over a sample of src/game
npm run test:architecture # layer and determinism guard
npm run check             # the blocking set: guard, typecheck, tests, sockets, build
```

The suite is organised by **scope**, not by environment. jsdom is a per-file
pragma (`// @vitest-environment jsdom`), because needing a DOM is a detail of how
a test runs, not a statement about what it is testing:

| Folder | What belongs | Files | Tests |
| --- | --- | --- | --- |
| `tests/unit/` | one module, no I/O | 38 | 255 |
| `tests/dom/` | components that need jsdom | 29 | 228 |
| `tests/integration/` | several real components, at most one seam faked | 11 | 109 |
| `tests/tooling/` | the coverage gate and bench harness themselves | 4 | 29 |

And the layers that are not Vitest suites at all:

| Layer | Runner | Catches | Blocks a PR |
| --- | --- | --- | --- |
| Unit, DOM, integration | Vitest | simulation, server, wire, screens | yes |
| Multiplayer smoke | real `ws` on a real port | handshake, snapshots, reconnect | yes |
| Browser smoke | Chromium on the built bundle | boot, renderer, picking, pause menu | yes |
| Architecture + coverage | scripts | layering, the `src/game` gate | yes |
| Soak, mutation | scripts | long-run drift, tests that assert nothing | no, dispatched |

`tests/tooling/` exists because four tests in the old `tests/unit/` folder had
the coverage scripts and the benchmark harness as their *subject*. They are good
tests; they just are not tests of Alloymarch, and putting them with the
simulation made the folder's size a misleading measure of the simulation's
coverage.

## The gate

One coverage threshold is enforced, and only one:

| Scope | Statements | Branches | Functions |
| --- | --- | --- | --- |
| `src/game/` (the simulation) | **85%** | **80%** | **80%** |

Currently **89.3% / 85.7% / 87.4%**, so there is a few points of headroom.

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
does the comparison itself — and `tests/tooling/coverageGate.test.ts` exercises its
failure path against a synthetic report, because a gate whose failure has never
been seen is decoration. If a future Vitest fixes this, the script can go; until
then, do not move the numbers back into `vitest.config.ts`.

## Where the coverage is

As of the last measurement (475 tests):

| Scope | Statements | Branches | Note |
| --- | --- | --- | --- |
| `src/game` | 89.3% | 85.7% | Gated |
| `src/content` | 100% | 91.7% | Data tables |
| `src/perf` | 94.4% | 98.2% | Pure statistics |
| `src/app` | 73.8% | 81.0% | Screens, DOM |
| `src/multiplayer` | 69.0% | 77.4% | Wire protocol, browser client |
| `src/battle` | 67.7% | 70.7% | Renderer, HUD, input |
| `src/audio` | 99.4% | 95.6% | WebAudio, fake graph |
| `server/` | 95.0% | 90.4% | Sockets, static files |

The uncovered mass is concentrated in four files, and it is not an accident:
`battleScene.ts`, `hud.ts`, `input.ts` and `battleController.ts`. They need a GPU
or a live pointer to mean anything. Covering them further would mostly test mocks.

## The gap between server and client

`determinism.test.ts` proves that *a* match replays into itself. That is
necessary and not sufficient, because the thing that plays an online match is not
a bare `createMatch` loop — it is `advanceRoom`, which batches wall-clock time
into fixed steps, clamps catch-up at a quarter second, and schedules bot
thinking between steps. If that wrapper ever changes the sequence of steps, two
machines reach different states and the server cannot reconcile them.

So the room stepping was extracted into `server/multiplayer/roomTick.ts`, and
`desyncAgreement.test.ts` drives *the code the server runs* against a plain
`stepMatch` loop from the same seed and the same bots, at the same tick, and
compares `hashMatch`. It also pins batching invariance: the same elapsed time
arriving as sixteen quarter-second chunks must produce the same match as one
step at a time. Both were checked against a deliberate scheduler change (bots
thinking after the step instead of before) and fail there.

Writing it found a bug in the test itself worth keeping in mind: the first
version shared one `BotController` between the two forks, and a controller
carries a think timer. Two simulations sharing one is exactly the aliasing that
causes a real desync, so the fixture now builds fresh controllers per fork.

## Many rooms, one server

`matchServer.test.ts` drives one room, which is where the interesting refusals
live. It cannot see what only appears with several rooms in flight:
`tick()` walks every room and hands each a slice of the same elapsed time, out of
one process, one event loop and one clock.

`tests/integration/roomLoad.test.ts` runs eight rooms and pins three things:

- **Lockstep.** Every room receives the same slice, so every room must advance
  the same number of steps. Measured as a delta after a warm-up tick, because a
  room stamps `lastUpdate` when it is created and the first slice is therefore
  longer for the room built first — comparing absolute ticks would be measuring
  the test's own setup time.
- **Isolation.** Two rooms are started from a *pinned* seed, so they begin
  indistinguishable. A move order sent to one must move that room and leave its
  twin untouched. A shared-state bug — anything that let one room's command
  reach another's simulation — breaks the twin comparison immediately.
- **Completion.** A room that ends by surrender must not disturb the rate the
  others advance at.

The whole file was checked against a deliberate shared-state bug (every room
advancing the first room): three of its four tests fail there. Tick *cost* is
reported, not asserted beyond a generous ceiling — the number is in the failure
message, where it is worth reading.

## The wire boundary, attacked

`protocol.test.ts` checks the three messages the client actually sends. That is
the happy path, and the happy path is not what a modified browser, a stale tab or
a script produces. `protocolFuzz.test.ts` generates hostile payloads from a
seeded PRNG — `NaN`, `±Infinity`, `1e308`, wrong types, truncated JSON, unknown
message types, 4096-character strings — and asserts three things:

- `parseClientMessage` either returns a message or `null`, and never throws.
- `handleMessage` never throws, never invents a room that nobody asked for, and
  still serves the next commander afterwards.
- A command cannot put a non-finite number into the simulation. Half the storm is
  *structurally valid* commands with poisoned coordinates, because purely random
  objects are rejected long before coordinates matter.

`validateCommand` is the defence here (`gatherUnits` rejects non-integer ids,
`finitePoint` rejects `NaN`, coordinates clamp to the map). Removing the parse
`try/catch` makes the first case fail; that is how the test was confirmed to
assert anything.

## The version handshake

The client bundle and the match server ship together, but a tab left open across
a deploy does not. It reconnects with the `Command` shapes it was built against,
and without a handshake that becomes a desync a few minutes into a live match —
the one failure this game cannot repair.

`PROTOCOL_VERSION` lives in `protocol.ts`. `hello` carries it; the server answers
a mismatch with a distinct `protocol-mismatch` message and closes the socket;
the browser client stops reconnecting and says "reload". A socket that has not
said hello cannot create a room, because it has not agreed on a message shape
yet. On the server the cases are a future version, an older build that sends no
version at all (`clientVersion: null`), and a conforming client that must stay
connected. In the browser, `tests/dom/protocolMismatch.test.ts` drives a stub
socket and asserts that no new socket is opened after the refusal, even thirty
seconds of fake time later.

## A real browser

The Node and jsdom suites cannot see a renderer come up, and the four largest
files in the project — `battleScene.ts`, `hud.ts`, `input.ts`,
`battleController.ts` — are precisely the ones they cannot reach honestly.
`npm run test:browser` closes that from the other end. It builds, serves `dist/`
through the real static handler in `server/index.ts`, and in headless Chromium
with SwiftShader it checks that:

- the title screen renders and offers its actions
- the skirmish setup lists battlefields and three AI ranks
- deploying starts a battle, the HUD mounts, and a canvas obtains a **WebGL
  context** — the difference between "the DOM mounted" and "the renderer came up"
- three seconds of ticking produce no console error and no page error
- Escape opens the field pause menu and RESUME closes it

It does not assert what is drawn. Visual regression on the WebGL canvas is flaky
across GPUs, and this test is here for the failures a unit test structurally
cannot catch: a broken import graph, a screen that throws on mount, a context
that never arrives.

## Soak

Every other suite plays for seconds. A match can run for 45 simulated minutes,
four commanders, several hundred entities, wrecks that linger, an AI that keeps
issuing waves, and on a server it is one process that is never restarted.
`scripts/soak-test.ts` plays fifteen simulated minutes of 2v2 through
`advanceRoom` and asserts the invariants that only a long run can break: every
coordinate and health value finite and on the map, entity and projectile counts
bounded, events drained, and the matchmaking actually working (units built, kills
taken — four idle bases would satisfy every bound by doing nothing).

It reports heap growth and tick-cost drift, and fails only on a gross regression:
a wall-clock number depends on the machine, and this project's rule is that such
a number informs a change but never gates one. `tests/integration/soakInvariants.test.ts`
runs the same loop for two minutes inside `npm test`, where a regression is found
on every run rather than in a dispatched workflow.

## Mutation testing

Coverage says a line ran. It does not say anyone checked it. `npm run mutate`
breaks `src/game` in small, *compiling* ways — comparison flips, `===`/`!==`,
`&&`/`||`, `+`/`-`, `Math.min`/`Math.max`, `return true`/`return false` — and
counts how many of the breakages a test notices. Operators that usually produce
a compile error are left out on purpose: a syntax error counted as a kill would
make the score meaningless.

It is not a gate, for the same reason the benchmarks are not: it runs for
minutes, and a survivor is a question — is there a test missing, or is the line
unnecessary? — rather than a red build. On the first sample over `movement.ts`
it read 60%, with survivors concentrated in `applySeparation`. That is the
correct answer to an uncomfortable question: the suites that assert
self-consistency cannot notice a change to absolute positions, because both
replay sides carry the mutation.

## What is tested beyond line coverage

- **Determinism** (`tests/integration/determinism.test.ts`): a match is recorded as a
  seed plus a command log, replayed into a fresh match, and `hashMatch` must
  agree. The fixture is held to having actually fought — units on the field,
  orders issued, casualties taken — because a replay of a match where nothing
  moves passes whether or not the simulation is deterministic. The hash itself is
  tested to *diverge* on health, position, credits, queues, projectiles and tick.
- **Architecture** (`scripts/check-architecture.mjs`): the simulation cannot
  import Three.js, the DOM, WebSockets or Node built-ins; the server cannot import
  the browser layer; `src` cannot import `bench/`.
- **Frame capture** (`tests/dom/frameCapture.test.ts`, `captureSession.test.ts`):
  the statistics, the URL gate and the phase runner, without a browser.
- **Audio** (`tests/dom/gameAudio.test.ts`): WebAudio has no jsdom
  implementation, so these drive a fake graph that refuses connections to
  anything that is not a node. They pin the decisions rather than the sound —
  what is scheduled, how loud, panned where, and what is suppressed: the mute
  and volume gates, a per-sound rate limiter (a hundred projectiles must not
  become a hundred voices), pan clamping, effect-to-sound mapping, and that every
  source started is also stopped, so nothing leaks a voice.
- **HUD per-frame cost** (`tests/dom/hudFrameCost.test.ts`): counts work rather
  than timing it, because a wall-clock assertion on a shared machine is flaky.
  The minimap used to allocate a `<canvas>` per frame (~60/s) and the overlay
  forced a layout flush per frame; both are now pinned at zero, and the tests
  were checked against the original code where each counts 60.
- **Benchmark harness** (`tests/tooling/benchHarness.test.ts`): fixtures are the size
  the documentation claims, which is what makes the benchmark numbers mean
  anything.
- **Ghost memory** (`tests/dom/fogGhost.test.ts`): a real `BattleScene`, one
  enemy turret, and the fog closing over it. The remembered structure must keep
  the model's own materials (darkened, translucent) rather than one flat pale
  material, must stop its idle turret sweep, and must come back in full colour
  and sweeping again when it is scouted a second time. The sweep is asserted to
  be *running* before the fog arrives, or freezing it would prove nothing. Both
  halves were checked against the old code: restoring the flat ghost fails the
  colour test, removing the freeze fails the turret test.
- **Light count** (`tests/unit/blastLights.test.ts`,
  `tests/dom/blastLightStability.test.ts`): three.js bakes the number of each
  light type into every lit material's shader, so a light that appears with the
  first explosion of a match makes the whole battlefield recompile. The tests
  hold the set of light objects in a real `BattleScene` identical before,
  during and after a blast, and assert that the blast still lights the ground —
  otherwise "no recompiles" would be satisfied by a dark pool. Ran against the
  old code, two of the three fail.

- **Visual lifetimes** (`tests/unit/visualPool.test.ts`): a pool entry is released
  on the first frame after its id stops arriving, never the one where it was created;
  a displaced entry is released rather than silently overwritten; a release that
  cascades (an entity dying must also drop its selection and range rings) drains both
  pools; and teardown releases what a mid-frame sweep has not. Written against
  `visualPool.ts` directly, with no GL context, because the bug this prevents was in the
  bookkeeping and not the pixels: `dispose()` freed a different set of objects than
  `rebind()` did, and the two had already drifted apart.
- **Material ownership** (`tests/unit/models.test.ts`): two units of a kind must share
  material objects, `cloneModelMaterials` must hand back exactly the clones the caller
  now owns (one per distinct source, not one per mesh), and disposing those must leave
  the shared cache usable by the next unit built. Restoring the old behaviour — collect
  every `MeshStandardMaterial` found on the model — fails the ownership test, which is
  how a corpse used to dispose geometry that living units were still drawing.
- **Modals** (`tests/dom/modalPanel.test.ts`, `tests/dom/resultsScreen.test.ts`): the
  shell rebuilds the panel instead of stacking a second one, a pause list is not a
  footer row, and a click inside the panel never counts as "clicked outside" — the rule
  that stops a volume-drag from dismissing the menu. The scoreboard's own tests pin the
  things a player reads: the verdict wording per outcome, the viewer's row marked as
  theirs, and that an online match offers no rematch.
- **Pause menu coupling** (`tests/dom/pauseMenu.test.ts`): the menu edits the mouse
  scheme but the HUD owns it, so the test flips the toggle and asserts the HUD's own
  hint lines relabel on the next frame. Deleting that hand-off leaves storage correct,
  the toggle truthful on next launch, and five lines of on-screen help naming the wrong
  mouse button — which is exactly the failure mode an extraction of this kind produces.

## The server

`tests/integration/matchServer.test.ts` drives `MatchServer` in-process with fake
clients — no socket, no port. That matters because the interesting server
behaviour is *refusal*, and a client's own code never exercises refusing itself:
a commander claiming another player's id, a guest rearranging the lobby, an
unknown fog mode, a command flood, a resume token from a match that is gone.
`tick(now)` takes its clock as an argument, so a 75-second reconnection timeout
is tested by advancing a number.

`tests/integration/serverHttp.test.ts` uses raw sockets against a real server, because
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

- **Desync reporting is still not wired into the client.** `hashMatch` is tested,
  and the server's stepping now agrees with a standalone loop tick for tick, but
  nothing calls `hashMatch` at runtime: a divergence between two *machines* —
  a different V8, a different `Math.hypot` — would be felt as a desync rather
  than reported. Putting a hash in the snapshot and comparing it client-side is
  the remaining piece, and it is the largest correctness gap in the project.
- **The browser smoke needs a real Chromium**, so `npm ci` alone is not enough;
  CI installs it. It is also the one test in the suite that cannot be run in a
  sandbox without a browser binary, so it is the one that is trusted on CI
  evidence rather than local evidence.
- **The mutation run is a sample.** Sixty mutants by default, roughly ten
  minutes. It finds what a sample finds; it is not a claim about `src/game` as a
  whole.
- **Nothing yet drives the client's view from a snapshot stream.** `applySnapshot`
  is exercised one snapshot at a time; nothing runs a match, ships thirty seconds
  of fog-filtered snapshots and asserts the client's `MatchView` agrees with the
  server's state tick by tick. That is the remaining layer between the fuzz test
  and the browser test.
- **No fault injection.** Reconnection is tested for a clean drop; a killed
  socket mid-frame, a restarted server process and a client that stops reading
  while the server keeps writing at 15 Hz are all untested.
- **`scripts/multiplayer-smoke-test.ts` still duplicates some of the server
  suite** over a real socket. It is worth keeping for the end-to-end handshake,
  but the in-process tests are the ones that pin behaviour.
- **Nothing asserts on the GPU.** Frame pacing is an in-app capture, not a test;
  see `bench/browser/README.md`. A player found the one stall the suite could
  not: the first units to kill each other froze the game for about a second,
  because an explosion added a light to the scene and recompiled every lit
  shader. The invariant is now pinned by counting lights, but nothing would
  have caught a different one-second hitch.
