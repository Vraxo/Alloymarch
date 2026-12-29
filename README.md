# Alloymarch

<p align="center">
  <img src="public/images/alloymarch-emblem.svg" width="220" alt="Alloymarch tank emblem" />
</p>

[![CI](https://github.com/Vraxo/Alloymarch/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Vraxo/Alloymarch/actions/workflows/ci.yml)

A Rusted Warfare–inspired real-time strategy **vertical slice**: one deterministic simulation, three hosts (browser, AI, authoritative server), one command language.

Build extractors on resource pools, raise factories, mass tanks and artillery, and break the enemy's last structure. Play a skirmish against one of three AI temperaments, or fight a human over the network with matchmaking, private rooms and reconnect.

## Play it

**Windows:** double-click `play.cmd`. It checks your Node version, installs dependencies on the first run, starts the client and match server together, and opens the browser when Vite is ready.

**VS Code:** open this folder and press `F5`. The default launch configuration runs both processes and opens the game. Additional launch entries start only the match server or only the Vite client.

**Terminal:**

```bash
npm install
npm run play                # client on :5173, match server on :8787, open browser
```

Open <http://localhost:5173>. Or run the two processes separately with `npm run dev` and `npm run server`. Node.js **20.19 or newer** is required.

### GitHub Pages

The static client is published to **<https://vraxo.github.io/Alloymarch/>** by
`.github/workflows/pages.yml` whenever `main` is updated. The Pages build runs
the real game and supports skirmish, the field manual, settings and the live 3D
menu backdrop. Online multiplayer needs an authoritative Node server, which a
static host cannot provide; the multiplayer card is hidden unless the repository
variable `ALLOY_SERVER_URL` is set to a reachable match server at build time.

Pages must be enabled once for the repository under **Settings → Pages → Source:
GitHub Actions**. After that, every push to `main` (or a manual run of the
**Deploy GitHub Pages** workflow) publishes the site.

---

## What is in the slice

| Area | Implemented |
| --- | --- |
| Economy | Continuous credits, Command Center base income, pool-bound one-cell Extractors with three tiers, anywhere-buildable Fabricators, production refunds |
| Construction | Builders and Combat Engineers, multi-engineer construction with three projected build beams and translucent work-in-progress structures, paid sites that stay blue wireframe blueprints — invisible, intangible and unattackable — until an engineer actually starts work, green field-repair beams for damaged units and structures, Repair Bays that heal and accelerate nearby construction, assist-build, repair, partial refunds on cancel |
| Production | Narrow 1x2-cell Land and Air factories with tier upgrades and 6-slot queues; rally points; 12 unit types |
| Combat | Armour classes (light/heavy/building/air), damage types, projectiles, splash, artillery that must stop, anti-air that cannot hit ground, laser interception |
| Defence | Turrets with branching upgrade paths (double-barrel Gun 2 → triple Gun 3, long-range Artillery, close-range Fire that pours a continuous flame jet — each with its own price, build time and a full refund on cancel, progress visible to anyone with vision), AA batteries, Repair Bay aura, Laser Defence that shoots down shells and missiles |
| Vision | Radius fog of war; server snapshots are filtered per team so the wire cannot leak hidden units or enemy credits |
| Command | Escape opens the field pause menu with live audio/display settings, box select, configurable left/right click orders, double-click select-all-of-type, context orders, attack-move, control groups, formation moves, placement grid, minimap, optional edge scroll, command card with 3D structure and vehicle snapshots, mouse-only pause button next to the credit balance, fullscreen toggle |
| AI | Three difficulty profiles that use the same commands and the same validation as a human; probes early, expands, upgrades, and escalates into combined-arms waves |
| Multiplayer | Server-authoritative 30 Hz matches, 15 Hz snapshots, quick match, six-character private rooms, a remembered commander callsign capped at 18 characters, practice-vs-AI on the server, 75-second reconnect window, surrender and results |
| Battlefields | Four green Rusted Warfare-style theatres: Verdant Basin, Tidal Pass (fordable river), Ember Hollow (lava calderas ringed by rock) and Ashwater Delta (river plus lava fields). The playfield edge is a clean out-of-bounds line rather than a literal rock wall. |
| Presentation | Green-versus-red team colours (your side is green), concrete-and-steel structures with faction paint only on trims and emblems, Three.js low-poly battlefield lit evenly across the whole view with no peripheral darkening, procedural surface texture on every unit and terrain material, a single-draw-call static short-grass carpet with uniform cover, excavated resource pits cut into the ground, destination pulses on move/attack/rally, a menu that runs a live AI-vs-AI skirmish through the real simulation and renderer, DOM command card with rendered structure and vehicle snapshots, burnt-out vehicle wrecks that linger after a kill, layered explosion blasts, 2D HUD overlay with readable world health bars, slow drifting fog banks with eased vision borders, procedural WebAudio effects, sampled CC0 UI cues, Inter UI type with IBM Plex display/mono accents — no external art assets |

The slice is deliberately 1v1. Naval, mech, experimental and superweapon production are outside its scope; the data tables leave room for them.

## Controls

These assume the default **left selects / right orders** scheme. The Settings page can swap the two buttons, and placement always uses left-click to deploy with right-click to cancel.

| Input | Action |
| --- | --- |
| Left click / drag | Select a friendly unit or box-select; click an enemy to inspect its owner, team, health and orders; left-click empty ground clears the selection |
| Left click on a friendly structure (engineer selected) | Assist its construction, or repair it if damaged |
| Right click a damaged friendly structure or unit (engineer selected) | Repair it with projected field-repair beams |
| `Shift` + engineer job | Queue a build, assist or repair behind the engineer's current job |
| Left click (factory selected) | Set the destination that newly produced units will move to |
| Right click | Move, attack, assist construction, repair, or set a factory rally |
| Double right click / `A` + click | Attack-move |
| `S` / `H` | Stop / hold position |
| `Ctrl` + `1`–`9` | Assign control group |
| `1`–`9` | Recall group (double-tap to centre) |
| Arrow keys / middle-drag | Pan camera |
| Screen-edge scroll | **Off by default**; enable it on the Settings page |
| Mouse scheme | **Left selects, right orders** by default; swap it on the Settings page |
| Mouse wheel | Zoom (panning is clamped so the camera never drags past the playfield) |
| `F` / `Space` | Focus Command Center / last alert |
| `Alt` + `Enter` | Toggle fullscreen |
| `Esc` | Open the field pause menu (settings, surrender, exit) — cancels an armed placement or attack-move first |
| `P` / `M` | Pause menu / mute battle SFX |

Buildings are placed from the command card: pick a structure, a tile grid appears, and left-click to queue it with the selected engineer (right-click cancels). With engineers selected, either click an unfinished site to assist it, or a damaged friendly structure or unit to repair it. Engineers keep firing while repositioning unless their weapon is marked `requiresStop` (artillery), and committing a move, attack or rally plays a short field-comm tone. Hold `Shift` while issuing an engineer job to queue it behind the current one; the queue is drawn on the map as numbered markers and chained waypoints. Issuing a job without `Shift` abandons the current engineering task and clears the queue; moving the engineer abandons the work and the whole queue too. A paid site remains a blue wireframe blueprint until an engineer reaches it and starts projecting beams — until then enemies cannot see, collide with or attack it, and it has no health bar. Select a factory and use the order button to set the destination that each new unit receives as it leaves production. Selected units draw a thin line to their current destination. The camera only edge-scrolls when you opt in; arrow keys and middle-drag always work.

## Settings

The home screen's **Settings** card opens a dedicated page rather than a popup. SFX and music have independent volume sliders and mute switches; muting a channel leaves its slider untouched, so restoring it returns to the same level. Edge scrolling, the mouse scheme (left-click selects and right-click orders by default, or the reverse) and fullscreen live on the same page, and audio preferences also apply to battle SFX. The menu score keeps playing across setup, the lobby, settings and the manual because those screens are not gameplay; it pauses only for a match.

## Field manual

The manual is a live companion: its panel runs a real fixed-step simulation for objectives, economy, construction, field repair, combat, air, fog and online rules. Pick a doctrine card or a tab to restart that demonstration instantly; the roster lists every unit and buildable structure with its cost.

## Menu theme

The home screen loops an optional track from `public/audio/menu-theme.mp3`. Drop
your own MP3 in at that exact path (served as `audio/menu-theme.mp3`); the menu
stays silent until the file exists. See `public/audio/README.md` for the UI cue
inventory and licensing notes.

## Multiplayer

The browser never simulates an online match. It sends commands and renders snapshots.

- **Callsign** is remembered between visits and capped at 18 characters; leading and repeated spaces are tidied as you type and the ends are trimmed when you leave the field.
- **Quick match** queues you for the next human commander.
- **Practice vs AI** creates a server-side match against the same bot used in skirmish.
- **Private room** returns a six-character code (`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, no ambiguous `I`/`O`/`0`/`1`). Sharing it starts the match when a second player joins.
- **Static hosting** (GitHub Pages) hides multiplayer unless the build is given `VITE_SERVER_URL` through the `ALLOY_SERVER_URL` repository variable.
- Every command is re-validated server-side; the server overwrites the claimed `playerId` with the sender's seat.
- Matches pause while a disconnected player has up to **75 seconds** to return. The browser keeps a resume token in `localStorage` and retries with backoff.
- `/api/health` reports uptime, connected clients and live rooms.

## Scripts

```bash
npm run dev            # Vite client (0.0.0.0:5173)
npm run server         # authoritative server with watch (0.0.0.0:8787)
npm run dev:all        # both, prefixed logs, one shutdown
npm run play           # both, then open the browser

npm run build          # typecheck + production bundle in dist/
npm start              # production server: serves dist/ and /ws

npm run typecheck      # browser + server TypeScript projects
npm test               # vitest suite: simulation, server, UI
npm run test:multiplayer  # real WebSocket end-to-end smoke test
npm run test:browser      # the built bundle in headless Chromium
npm run test:soak         # 15 simulated minutes of 2v2, invariant checks
npm run mutate            # mutation score over a sample of src/game
npm run test:architecture # layer/determinism guard
npm run check          # architecture + typecheck + unit + multiplayer + build
npm run test:coverage  # coverage report + the src/game threshold

npm run bench          # CPU benchmarks (informational, never gates check)
npm run bench:json     # same, plus bench-results/bench.json
```

Coverage is measured with `npm run test:coverage`, and one threshold is enforced: the simulation (`src/game`) must stay above 85% statements / 80% branches. See [`docs/testing.md`](docs/testing.md) for the numbers, why only that layer is gated, and the known gaps.

Benchmarks measure the simulation tick and the main-thread scene work: tick cost at realistic and stressed entity counts, AI thinking, pathing cold vs warm, fog mask repaint, model building, click raycasts and mask shaping. They print numbers and never fail a build — see [`bench/README.md`](bench/README.md) for the tables, the reference figures and what has already been found with them.

Frame pacing needs a real GPU, so it is measured in the browser instead. Open `http://localhost:5173/?perfCapture=scripted` while `npm run dev` is running: the game starts a fixed skirmish, records four phases, and prints a frame-time table to the console. `?perfCapture=manual` records a normal session until F8. `npm run bench:browser` does the same thing headlessly in Chromium, which is how the Benchmarks workflow runs it — dispatch that from the Actions tab, or add a `bench` label to a pull request, and both tables appear on the run summary. See [`bench/browser/README.md`](bench/browser/README.md).

Headless tools:

```bash
npx tsx scripts/simulate.ts 20261205 900 normal   # seed, seconds, difficulty
```

The simulator prints the winner, duration, per-player economy, army composition and kill/loss stats. It runs the same `createMatch`/`stepMatch` loop as the browser and server.

## Architecture in one minute

```
src/engine                the game's own primitives: math, formatting, step clock, pools
src/game, src/content     pure deterministic simulation (no DOM, no Three.js, no Node)
src/battle                browser host: Three.js scene, HUD, input, audio, controller
src/app                   menus, skirmish setup, multiplayer lobby, shared DOM
src/multiplayer           shared wire protocol + browser WebSocket client
server                    authoritative rooms, command validation, snapshots, static dist
scripts                   headless simulation, multiplayer smoke test, guards
tests                     determinism, commands, AI, fog of war, maps, protocol
```

The browser, the AI and the server all call the same `createMatch` and `stepMatch`. The AI is just a command producer, not a privileged simulation shortcut. Snapshots are built by `createSnapshot(state, viewerTeam)` and filtered through fog of war before they reach a client.

### The engine layer

There is no third-party game engine here, so the game grew its own bottom layer:
`src/engine`. It holds the primitives two or more hosts have to agree on — angle
wrapping, clamping, number and colour formatting, the fixed-step banking clock, the
per-frame visual pool — and nothing else. It cannot import `three`, the DOM, `src/game`
or anything above it, and `npm run test:architecture` fails the build if it ever does.
The engine is also compiled under `tsconfig.server.json` with `lib: ["ES2022"]` and no
DOM types, so an accidental `window` reference is a type error, not a browser-only
surprise.

The rule for what earns a place: **a module joins the engine when two hosts need the
same behaviour, not when two files have similar code.** Three call sites rounding a
number is a primitive. Two call sites that merely *look* alike but disagree about what
a frame means — the battle loop, the attract backdrop, the manual's demonstrations —
stay separate, and only the part they genuinely share moves down. Anything that is one
screen's layout, wording or click handling belongs in the shell, however tidy it would
look in a shared folder. That is why `src/engine` is four small files and not a
`utils.js`: a primitive has a definition of correctness that a caller cannot see, so
two implementations can be quietly different.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for tick order, the wire protocol, determinism rules and the reconnect lifecycle.

## Determinism

- Fixed 30 Hz step (`SIM_DT`), explicit seeded RNG (`src/game/rng.ts`), no `Math.random` in simulation or content.
- Commands are queued for a specific tick and applied in order.
- The unit suite runs two independent matches with the same seed and orders and asserts byte-identical snapshots.
- `npm run test:architecture` enforces the layering: simulation cannot import Three.js, the DOM, WebSockets or Node built-ins; the server cannot import the browser layer.

Two known limits: floating-point math is deterministic on a given engine/browser build (not guaranteed across all JS engines), and the AI-vs-AI mirror can stall in long defensive games. The vertical slice mitigates the latter with jittered attack waves and building-only elimination.

## Repository layout

```
index.html                Vite entry + inline favicon
src/main.ts               boot
src/app/                  App shell, screens, styles, shared DOM (modals, prefs)
src/engine/               host-neutral primitives: math, format, step clock, pools
src/game/                 simulation, commands, AI, fog, snapshots
src/content/              units and buildings data tables
src/battle/               renderer, HUD, input, controller
src/battle/render3d/      Three.js models, terrain, scene
src/audio/                procedural WebAudio
src/multiplayer/          protocol, browser client
server/                   HTTP + WebSocket server, rooms, static files
scripts/                  simulate, smoke test, dev orchestration, architecture check
bench/                    CPU benchmarks (vitest bench), browser capture, findings
src/perf/                 pure frame-capture statistics (no DOM, unit tested)
docs/testing.md           what is tested, the coverage gate, and the known gaps
tests/unit/               vitest: one module, no I/O
tests/dom/                vitest: components that need jsdom
tests/integration/        vitest: server, simulation, wire, browser client
tests/tooling/            vitest: the coverage gate and bench harness themselves
```

## Credits

Designed as a mechanics study of **Rusted Warfare** (Corroding Games). Code, art and audio in this repository are original and procedurally generated. Built with TypeScript, Vite, Three.js and `ws`.
