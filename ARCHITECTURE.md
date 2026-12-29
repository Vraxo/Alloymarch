# Architecture

Alloymarch is built around one constraint: **the rules of the game must not know where they are running.**

The same `src/game` code advances a local skirmish, the headless simulator and the authoritative match server. Presentation is an observer of snapshots, never a second implementation of the rules.

```
                         ┌──────────────────────────────┐
                         │  src/game + src/content      │
                         │  pure deterministic sim      │
                         │  createMatch / stepMatch     │
                         └───────────┬──────────────────┘
                                     │
        ┌────────────────────────────┼────────────────────────────┐
        │                            │                            │
┌───────▼────────┐          ┌────────▼─────────┐        ┌─────────▼────────┐
│ browser host   │          │ headless tools   │        │ match server     │
│ battleController│         │ scripts/simulate │        │ MatchServer      │
│ 30 Hz local    │          │ AI vs AI         │        │ 30 Hz, 15 Hz net │
└───────┬────────┘          └──────────────────┘        └─────────┬────────┘
        │ snapshots                                               │ snapshots
┌───────▼────────┐                                        ┌───────▼────────┐
│ Three.js scene │                                        │ OnlineClient   │
│ HUD / input    │◄──────────── src/multiplayer ──────────►│ WebSocket      │
└────────────────┘                                        └────────────────┘
```

## Layers and allowed dependencies

| Layer | May import | Must not import |
| --- | --- | --- |
| `src/engine` | standard JS | everything else — it is the floor |
| `src/game`, `src/content` | each other, engine, standard JS | Three.js, DOM, `ws`, Node built-ins, browser layer |
| `src/multiplayer/protocol.ts` | game types | platform modules |
| `src/multiplayer/onlineClient.ts` | protocol, `app/preferences` (storage only) | Three.js, server |
| `src/battle`, `src/app` | game, content, engine, protocol, Three.js | `server/**` |
| `server/**` | game, content, engine, protocol, Node/`ws` | `src/battle`, `src/app`, `src/audio` |
| `scripts/**` | game, server (smoke test only) | — |

`npm run test:architecture` enforces these boundaries, plus:

- no `Math.random` in the simulation or content tables;
- no `document` / `window` globals in the simulation;
- no host globals, and no upward imports, in `src/engine`;
- every host (`battleController`, `matchServer`, `simulate`) contains `createMatch` and `stepMatch`;
- the required npm scripts exist.

## Engine layer

`src/engine` is the game's own bottom layer: small, host-neutral primitives that
the simulation and every presentation surface would otherwise each reimplement.
It imports nothing — not `src/game`, not Three.js, not the DOM — and the
architecture check enforces that, including a ban on `window`, `document`,
`requestAnimationFrame` and `performance.now` anywhere inside it. Adding
`src/engine` to `tsconfig.server.json`'s include list proves the point a second
way: the engine compiles against `lib: ["ES2022"]` with no DOM at all.

| Module | What it owns |
| --- | --- |
| `math.ts` | `clamp`, `clamp01`, `clampByte`, `lerp`, `remap`, `approach`, `damp`, `wrapAngle`, `angleDelta`, `lerpAngle`, `angleBetween`, `distance`, `spreadAngle`, `directionOf` |
| `format.ts` | `formatNumber`, `formatCost`, `formatClock`, `formatPercent`, `cssPercent`, `toCssColor` |
| `stepClock.ts` | `StepClock` — fixed-step banking, per-frame budgets, backlog discard, frame-delta clamping |
| `visualPool.ts` | `VisualPool` — keyed per-frame objects with one release callback and a sweep that collects everything not seen |

Three rules decided where the line was drawn, and they are worth stating because
they are what makes this layer more than a `utils.js`:

- **Anything a host and the simulation must agree on lives below both of them.**
  `wrapAngle` now drives both `steerToward` and the renderer's turret smoothing,
  so a hull's heading and its drawn heading cannot disagree about which way is
  short. One clamp means one rounding behaviour, which is what makes two machines
  comparing a replay hash comparable in the first place.
- **A policy belongs in one function, not in three copies of the same arithmetic.**
  The catch-up rules a frame loop needs — bank the remainder, cap the steps, drop
  the debt rather than deferring it, refuse a minute-long delta from a restored
  tab — were written out separately in the battle controller, the attract backdrop
  and the manual demonstrations. `StepClock` holds that policy; each host still
  owns its `requestAnimationFrame` loop and what a step means, because those
  genuinely differ.
- **Time-based smoothing is a primitive.** Four `1 - Math.exp(-dt * n)` calls in
  the renderer became `damp(dt, n)`. The inline forms were correct but each was a
  chance to write the version that runs at a different speed on a 120 Hz panel.
- **A lifetime is a primitive too.** `VisualPool` came out of the renderer, where six
  `Map`s each hand-rolled the same three moves — create on first sighting, keep while
  the id keeps arriving, destroy when it stops — and had to repeat them on death, on a
  sweep, on a match switch and on teardown. Four of those paths had already drifted:
  `dispose()` leaked the cloned materials `rebind()` freed, and both un-hooked
  selection rings from a different place. The pool makes "how many ways can this object
  die?" one question with one answer, and it is Three.js-free so the lifecycle is
  testable without a GL context.

The renderer's `disposeGroup` sits just below the line: it is the mirror-image rule
about *ownership*, and it is why `cloneModelMaterials` now returns the clones it made.
A model is assembled from shared cached geometry and materials so a hundred tanks draw
in one batch; releasing one must free only what that instance was handed its own copy
of. Asking the scene to guess — "traverse and dispose whatever looks like a material" —
is what made the wrecks free shared geometry out from under living units. Ownership is
now decided where the object is made, and `tests/unit/models.test.ts` asserts the
shared cache survives a release.

`src/app/preferences.ts` sits just above the line on purpose: it is the one door
to `localStorage`, so a key is spelled once, each value knows its own encoding,
and a browser that *refuses* storage (Safari in private mode throws on property
access) degrades to an in-memory store instead of taking the menu down with it.

## Simulation

### Match creation

`createMatch({ seed, mapId, players, startingCredits })` produces:

- a procedurally generated, mirror-symmetric `MatchMap` with spawns, rock rim, water channels and amber resource pools;
- one Command Center per player team at the spawn, plus starting Builders and a Scout;
- a navigation grid (`NavGrid`) for pathfinding;
- `MatchState`: entities, projectiles, effects, players, queued commands, tick, phase and seeded RNG state.

`Match` bundles the state with the nav grid. The grid is rebuilt only at creation; terrain never changes during a match.

### Tick order

`stepMatch(match)` advances exactly one fixed step (default `1/30` s):

1. Increment tick/time, clear per-tick events.
2. Drain the command queue: each command is validated, then applied in submission order.
3. Economy: credits, income, upkeep-free production accounting and player stats.
4. Structures: construction progress, upgrades, production queues, repair auras.
5. `BattleHud` owns the field pause menu, including the in-battle settings panel; `BattleInput` delegates Escape to `BattleController` when wired.
5. Laser defences: intercept eligible projectiles.
6. Units: orders, pathing, movement, separation, target acquisition and firing.
7. Separation pass.
8. Projectiles: travel, impact, splash, damage.
9. Effects: TTL decay.
10. Eliminations and victory: a player with no structures is out, even if vehicles survive; the match ends when one team remains or the 45-minute cap is reached.
11. Compact removed entities and refresh counts.

All randomness comes from `nextRandom(state)`, which mutates `state.rngState` and is therefore part of the snapshot/replay state.

### Movement

Vehicles are steered, not teleported along a path. `steerToward(unit, desired, dt)` folds the turn through `wrapAngle` and clamps it with
engine `clamp`, then rotates `unit.facing` toward the travel bearing at a hull-specific rate — heavy armour turns slowest, scout chassis and aircraft fastest — and returns how much of the turn is still outstanding. `stepToward` only commits forward travel in proportion to that alignment, so a unit always drives nose-first and a reversal describes an arc instead of swapping heading in one tick. Waypoint following splits the per-tick distance budget across the remaining path, so multi-waypoint moves keep a single coherent heading.

`facing` is hull heading; `aim` is weapon bearing. Only movement writes `facing`. A unit that stops to shoot tracks its target in `aim`, so the chassis holds the heading it drove in on while the turret swings — and the renderer drives the hull from actual travel rather than from either angle.

Group move orders are gently re-targeted. A re-issued `move`/`attack-move` whose destination lands near a unit's current goal (within `ORDER_SLACK`) only nudges that goal instead of clearing the path and re-slotting the formation, so a column keeps driving while the front drifts. A genuinely different destination still replans. Engineers likewise use a small hysteresis band so separation shoving cannot flip them between walking and working several times a second.

Obstacles carry a penalty instead of a hard wall. `NavGrid.cost` is a per-tile multiplier that `refreshTileCosts` raises on every tile touching a blocked one, which both discourages clipping corners and lets A* take a deliberate shortcut when it is clearly shorter. A route that fails is retried roughly three times a second rather than leaving the unit parked.

### Effects

`MatchState.effects` is a flat list of TTL'd visual events consumed only by the renderer. Muzzle flashes, impacts and explosions are plain entries; `flame` is a short-lived jet emit, and `wreck` is a nine-second corpse carrying the dead vehicle's `modelKind` and `facing` so the renderer can build a charred copy of the exact hull that died. Effects never influence simulation outcomes.

Explosion lighting comes from a fixed pool (`src/battle/render3d/blastLights.ts`) resident in the scene from the first frame. three.js folds the *number* of each light type into every lit material's shader, so an explosion that brings its own `PointLight` obliges the renderer to recompile the terrain, every hull and every structure the first time one plays — a one-second stall on a phone, arriving exactly when the first two units trade kills. The pool only ever moves and dims lights; nothing may add, hide or remove one after construction.

### Commands

`Command` is a discriminated union: `move`, `attack`, `hold`, `stop`, `build`, `assist-build`, `cancel-build`, `repair`, `produce`, `cancel-production`, `upgrade` (with an optional `targetLevel` for branching trees such as the turret's), `cancel-upgrade`, `set-rally`.

`validateCommand(state, command)` is the single authority. It checks ownership, phase, resources, footprint, terrain, occupancy, production capability, queue length, entity cap, upgrade availability and target validity. The browser calls it locally for instant feedback; the server calls it again for every network command. Applying a command never re-checks ownership; validation always precedes application.

### Fog of war

`computeTeamVisibility` rasterises a radius around every entity a team owns. `createSnapshot(state, viewerTeam)`:

- includes all own entities;
- includes enemy entities only inside current vision;
- hides enemy projectiles outside vision;
- zeroes enemy credits and income;
- includes stats for the results screen.

Spectators/tests call `createSnapshot(state, null)` for an unfiltered view.

Buildings that leave vision disappear from the snapshot; last-known ghost structures are a client-side memory concern, deliberately outside the simulation. The renderer draws a remembered structure with its own materials darkened toward the fog and its animations stopped — `updateVisual` parks a ghost where it was last seen and returns before touching any clock. A ghost that keeps sweeping its gun reads as a live defence, and one drawn as a flat pale silhouette reads as brighter than the thing it is supposed to be a memory of. Enemy units are not remembered at all: they vanish with the vision.

## Local browser host

`BattleController` composes four presentation systems around the simulation:

- `BattleScene` — Three.js camera, terrain, models, selection rings, placement ghost, health/selection overlay;
- `BattleHud` — DOM top bar, alerts, command card, selection panel, minimap, pause and results overlays;
- `BattleInput` — pointer/keyboard handling, translating gestures into `Command`s;
- `GameAudio` — procedural WebAudio synthesis, no asset files.

The loop uses `requestAnimationFrame` and a shared `StepClock`: real time is banked,
at most the quality tier's `maxSimSteps` fixed calls run per frame, and the leftover
debt is capped at two steps. Two bot controllers are stepped at most once per fixed tick (in local play, one) via `thinkAndEnqueue`. After stepping, one fog-filtered snapshot is applied to `MatchView`; the scene and HUD render from that view.

Online, the browser does not create a `Match` at all. It renders the server's snapshots and sends commands through `OnlineClient`. The controller subscribes to match end, opponent-away/back and connection state.

The three hosts that step a match in a browser — the battle, the attract-mode backdrop
and the field-manual demonstrations — all build it from the same `StepClock`, so a slow
phone drops simulation steps identically in a skirmish and on the title screen. Their
`requestAnimationFrame` loops stay separate, because what each does per step genuinely
differs: bots and snapshots, a camera that reframes on action, or a scenario that
restarts on a timer.

`src/app/settingsControls.ts` draws the audio rows and toggles once, and both the menu
settings page and the in-battle pause screen call it with their own surface name. Each
had grown its own copy of the mute switch — four in total, all deriving the next state
from the button's class list, and only some of them mirroring `aria-pressed` or
repainting the slider fill.

Two further splits in the same direction came from asking which of the HUD's jobs do
*not* run every frame:

- `src/app/modalPanel.ts` is the shell the pause menu, the results screen and the
  confirmation dialogs are built from — unhide, empty, tag/title/copy, a row of buttons,
  and the one detail every copy had to rediscover: a backdrop click dismisses only when
  the click landed on the dimmed field, so dragging a volume slider and releasing outside
  its track never closes the menu.
- `src/battle/pauseMenu.ts` is the whole field pause menu, extracted from `BattleHud`.
  The HUD diffs a match snapshot; the pause menu renders while the simulation is stopped
  and rebuilds from user preferences, so it owned three fields and four methods nothing
  else in the class read. The HUD keeps the mouse scheme (the input layer and five hint
  lines read it) and hands the menu a getter and a setter; `tests/dom/pauseMenu.test.ts`
  asserts that flipping the scheme in the menu still relabels the HUD's own hints on the
  next frame, which is the coupling that split could silently break.

The split rule for the shell is the mirror of the engine's: shared *structure* moves into
`src/app`, but shared *state* needs an owner. A modal has no state of its own beyond
which overlay is up, so six call sites can share one builder. The mouse scheme does have
state, so exactly one module reads and writes it and everyone else is told.

## AI

The bot is an ordinary player:

- its own `BotController` (thinking cadence, reserved pools, attack timing);
- it reads only what its team can see;
- it emits the same `Command` objects as the UI, validated by `validateCommand`;
- it is deterministic given state and tick.

Each difficulty changes think interval, builder/extractor targets, wave value and delay, first-probe time, upgrade budget and unit composition. The opening reserves credits for expansion, then production takes over. Once a wave is ready — or the first-probe timer expires with at least two combat units — the bot attack-moves at the enemy spawn. Idle reinforcements muster forward; scouts patrol; threatened bases pull the army back.

### One rank, defined once

`src/game/difficulty.ts` is the only place a rank exists: display name, bot seat
name, blurb, income multiplier and the AI's own tuning live in one table, keyed by
`BotDifficulty`. It is in `src/game` rather than in the menu because the income
bonus (0.9 / 1.0 / 1.15) changes what the match *does*, so the browser host and the
authoritative server have to read the same number — two ternaries that drifted apart
would have made a Veteran bot cheaper online than in a skirmish, which is exactly the
class of bug the shared simulation exists to prevent.

`normalizeDifficulty` is the wire guard. The server used to type-cast
`message.difficulty` and forward it, so a crafted value reached a seat and a bot
controller keyed on a rank its tuning table did not contain.

## Match server

`startGameServer` owns one HTTP server and one WebSocket server.

- `GET /api/health` → `{ ok, service, clients, rooms, uptimeSeconds }`.
- `GET /ws` upgrades to a WebSocket; all other paths serve `dist/` (production) or explain how to build it.
- Each socket is a `Client` with id, name, resume token, room and player seat.
- `MatchServer.tick()` runs on a 10 ms interval. Each live room accumulates real time and steps its shared `Match` at 30 Hz, broadcasting at 15 Hz.
- Server time drives match state; client clocks are irrelevant.

### Room lifecycle

```
idle ──find-match──► queued ──second player──► playing ──victory/surrender──► finished
  │                     │                          │
  │                     └──cancel-queue──► idle    ├──disconnect──► paused (75 s)
  │                                                │        └──resume──► playing
  └──create-room──► lobby ──join-room──► playing   └──timeout──► finished
```

- Queue: first waiting player in, pending players notified of position and size.
- Private rooms: six-character code from an unambiguous alphabet; the host is the first seat; joining starts the match.
- Practice: the room is created with a server-side bot seat at the chosen difficulty.
- Reconnect: `handleDisconnect` marks the seat disconnected, pauses the match and notifies the opponent. A new socket sends `hello` with the stored resume token; `tryResume` re-attaches the same player id, resends `match-start`, and the match resumes from the same tick. After 75 seconds the seat is forfeited.
- Commands: the server overwrites the claimed `playerId` with the sender's seat, validates, and queues for the next tick. Rejections return an `error` message.
- Finished rooms linger briefly for results, then are reaped.

### Wire protocol

Client → server:
`hello`, `find-match`, `cancel-queue`, `create-room`, `join-room`, `leave-room`, `command`, `resume`, `surrender`, `ping`.

Server → client:
`welcome`, `queue-status`, `room`, `room-closed`, `match-start`, `snapshot`, `match-end`, `opponent-left`, `opponent-back`, `error`, `pong`.

`match-start` carries the seed, map id, the full `MatchMap`, player seats, the viewer's player id and the first fog-filtered snapshot, so the client can build the scene without sharing simulation code paths.

`parseClientMessage` rejects malformed JSON; handlers validate message-specific fields. The protocol module is platform-free and imported by both Vite and the server build.

## Tests

| Suite | What it proves |
| --- | --- |
| `tests/integration/simulation.test.ts` | Same seed/orders → identical snapshots; economy accrues at a fixed rate; building-only elimination |
| `tests/unit/commands.test.ts` | Ownership rejection, movement, production costs/refunds, extractor placement rules, upgrades, turret upgrade tree (branching prerequisites, per-mount weapon profiles, cancel refunds) |
| `tests/unit/ai.test.ts` | Bot orders are always valid, the bot expands and builds combat units, difficulty scales output |
| `tests/integration/visibility.test.ts` | Fog hides enemies and enemy economy, spectators see all |
| `tests/unit/map.test.ts` | Deterministic, passable, mirrored maps with reachable pools |
| `tests/unit/protocol.test.ts` | Parsing, malformed input rejection, full match-start round trip |
| `tests/dom/appScreens.test.ts` | The DOM shell renders home, skirmish, lobby and manual screens and persists settings |
| `tests/integration/onlineClient.test.ts` | The real browser WebSocket client connects, matches against a practice bot, receives snapshots and sends commands |
| `tests/integration/matchServer.test.ts` | Practice seats are named from the shared difficulty table; a rank sent on the wire that is not in the table falls back instead of inventing one |
| `tests/unit/engineMath.test.ts` | Clamp bounds, angle wrap at the seam, short-way-around interpolation, frame-rate-independent `damp` |
| `tests/unit/engineFormat.test.ts` | Currency/clock/percent output (no negative clocks, no 140% health bars), and the audio preference store persisting and re-pushing |
| `tests/unit/stepClock.test.ts` | Banking, per-frame budgets, backlog discard, restored-tab deltas, paused hosts accruing no debt |
| `tests/unit/difficulty.test.ts` | Rank ordering, monotonic income/aggression, unique seat names, junk-rank sanitisation |
| `tests/unit/visualPool.test.ts` | Entries survive only the frames they are seen in, a displaced entry is released not overwritten, cascading releases (entity → its rings) and teardown both drain the pool, and a sweep during a release cannot skip an entry |
| `tests/dom/modalPanel.test.ts` | Panel rebuild replaces rather than accumulates, list vs footer button layouts, and backdrop dismissal that ignores a click inside the panel |
| `tests/unit/models.test.ts` | Every unit of a kind shares one material, a cloned model owns exactly the clones it was handed, and releasing them leaves the shared cache usable |
| `tests/unit/preferences.test.ts` | Key registry, each value's encoding, and a browser that refuses `localStorage` degrading instead of throwing |
| `scripts/multiplayer-smoke-test.ts` | Real WebSocket clients: matchmaking, commands, surrender, private rooms, practice AI, match end |
| `scripts/check-architecture.mjs` | Layering, engine host-neutrality and determinism guards |

## Determinism policy

- One fixed step, no wall-clock timestamps inside the simulation.
- Seeded RNG state lives in `MatchState` and advances only through `nextRandom`.
- Commands carry a target tick and are drained in order.
- Snapshots are plain JSON data; no class instances or host objects cross the wire.
- `Math.random`, DOM access, Node APIs and rendering imports are banned from `src/game`/`src/content` by the architecture check.

Floating-point results are stable within a JS engine/runtime; cross-engine bit-exactness is not promised. Replays and cross-platform lockstep would need fixed-point arithmetic or a small deterministic math library — a planned extension, not a slice requirement.

## Extension points

- **New units/buildings:** add data to `src/content`, extend the `UnitKind`/`BuildingKind` unions, add a model in `src/battle/render3d/models.ts`. Combat, production, AI and validation pick them up from the data tables.
- **New AI rank:** add one entry to `DIFFICULTY_PROFILES` in `src/game/difficulty.ts`. The menu list, the skirmish briefing, the local roster's income and the server's bot seat all derive from it.
- **New deployment pad:** add one entry to `COMMANDER_COLORS` in `src/content/commanderColors.ts`. The renderer's `COMMANDER_PALETTES` and `TEAM_PALETTES` are built from that table, so the DOM shell and the 3D field cannot drift on what a pad looks like.
- **New host-visible setting:** add the key to `PREF_KEYS` in `src/app/preferences.ts` and read it through the helper matching its encoding.
- **New modal or confirmation dialog:** call `showModal` in `src/app/modalPanel.ts` rather than rebuilding a `modal-panel` by hand; it owns the panel classes, the button layouts and the backdrop rule.
- **New per-frame visual in the renderer:** add a `VisualPool` in `battleScene.ts` with its release callback, `acquire` it while syncing from the view, and `sweep` at the end. Do not add a `Map` and a hand-written teardown pass — that is the shape that leaked.
- **Commander colours:** the pad palette lives in `src/content/commanderColors.ts`; the renderer's `COMMANDER_PALETTES` and the DOM hex strings are both read from it, so a hue is tuned in one place.
- **New maps:** add a `MAP_PRESETS` entry and generation parameters in `src/game/map.ts`.
- **New game modes:** implement another server room type or a new controller config; keep commands and `stepMatch` untouched.
- **Replays:** persist seed + command log + per-tick hashes; the headless runner already exists.
- **Spectators:** `createSnapshot(state, null)` is already the unfiltered view.
