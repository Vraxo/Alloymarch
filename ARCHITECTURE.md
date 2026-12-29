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
| `src/game`, `src/content` | each other, standard JS | Three.js, DOM, `ws`, Node built-ins, browser layer |
| `src/multiplayer/protocol.ts` | game types | platform modules |
| `src/multiplayer/onlineClient.ts` | protocol | Three.js, server |
| `src/battle`, `src/app` | game, protocol, Three.js | `server/**` |
| `server/**` | game, protocol, Node/`ws` | `src/battle`, `src/app`, `src/audio` |
| `scripts/**` | game, server (smoke test only) | — |

`npm run test:architecture` enforces these boundaries, plus:

- no `Math.random` in the simulation or content tables;
- no `document` / `window` globals in the simulation;
- every host (`battleController`, `matchServer`, `simulate`) contains `createMatch` and `stepMatch`;
- the required npm scripts exist.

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

Vehicles are steered, not teleported along a path. `steerToward(unit, desired, dt)` rotates `unit.facing` toward the travel bearing at a hull-specific rate — heavy armour turns slowest, scout chassis and aircraft fastest — and returns how much of the turn is still outstanding. `stepToward` only commits forward travel in proportion to that alignment, so a unit always drives nose-first and a reversal describes an arc instead of swapping heading in one tick. Waypoint following splits the per-tick distance budget across the remaining path, so multi-waypoint moves keep a single coherent heading.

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

The loop uses `requestAnimationFrame`, accumulates real time, and runs at most four fixed `stepMatch` calls per frame. Two bot controllers are stepped at most once per fixed tick (in local play, one) via `thinkAndEnqueue`. After stepping, one fog-filtered snapshot is applied to `MatchView`; the scene and HUD render from that view.

Online, the browser does not create a `Match` at all. It renders the server's snapshots and sends commands through `OnlineClient`. The controller subscribes to match end, opponent-away/back and connection state.

## AI

The bot is an ordinary player:

- its own `BotController` (thinking cadence, reserved pools, attack timing);
- it reads only what its team can see;
- it emits the same `Command` objects as the UI, validated by `validateCommand`;
- it is deterministic given state and tick.

Each difficulty changes think interval, builder/extractor targets, wave value and delay, first-probe time, upgrade budget and unit composition. The opening reserves credits for expansion, then production takes over. Once a wave is ready — or the first-probe timer expires with at least two combat units — the bot attack-moves at the enemy spawn. Idle reinforcements muster forward; scouts patrol; threatened bases pull the army back.

Difficulty also applies an income multiplier (0.9 / 1.0 / 1.15) in both local and server matches, matching the practice-AI profile on the server.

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
| `scripts/multiplayer-smoke-test.ts` | Real WebSocket clients: matchmaking, commands, surrender, private rooms, practice AI, match end |
| `scripts/check-architecture.mjs` | Layering and determinism guards |

## Determinism policy

- One fixed step, no wall-clock timestamps inside the simulation.
- Seeded RNG state lives in `MatchState` and advances only through `nextRandom`.
- Commands carry a target tick and are drained in order.
- Snapshots are plain JSON data; no class instances or host objects cross the wire.
- `Math.random`, DOM access, Node APIs and rendering imports are banned from `src/game`/`src/content` by the architecture check.

Floating-point results are stable within a JS engine/runtime; cross-engine bit-exactness is not promised. Replays and cross-platform lockstep would need fixed-point arithmetic or a small deterministic math library — a planned extension, not a slice requirement.

## Extension points

- **New units/buildings:** add data to `src/content`, extend the `UnitKind`/`BuildingKind` unions, add a model in `src/battle/render3d/models.ts`. Combat, production, AI and validation pick them up from the data tables.
- **New maps:** add a `MAP_PRESETS` entry and generation parameters in `src/game/map.ts`.
- **New game modes:** implement another server room type or a new controller config; keep commands and `stepMatch` untouched.
- **Replays:** persist seed + command log + per-tick hashes; the headless runner already exists.
- **Spectators:** `createSnapshot(state, null)` is already the unfiltered view.
