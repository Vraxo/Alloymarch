/**
 * Simulation benchmarks.
 *
 * The tick is the one number that decides how much of a frame the renderer can
 * have: `stepMatch` runs at a fixed 30 Hz and every host — browser, server,
 * headless sweep — pays it. Nothing here touches the DOM or three.js; this is
 * `src/game` exactly as the authoritative server runs it.
 *
 * Read the two "play" rows first. They are what this build actually produces:
 * a two-bot skirmish that peaks around 60 entities. Everything below them is
 * either a slice of that tick, or a deliberately larger synthetic state marked
 * as such — the point of the big rows is to answer "where does the tick stop
 * fitting in 33 ms", not "what does a match cost today".
 */
import { describe, bench } from "vitest";
import { createBot, thinkAndEnqueue } from "../src/game/ai";
import { createSimContext } from "../src/game/context";
import { SIM_DT } from "../src/game/constants";
import { createMap } from "../src/game/map";
import { stepMatch } from "../src/game/match";
import { findPath, rebuildNavGrid } from "../src/game/pathfinding";
import { computeTeamVisibility } from "../src/game/visibility";
import { createSnapshot } from "../src/game/snapshot";
import { applySeparation, requestPath, setUnitGoal } from "../src/game/movement";
import type { BotDifficulty, UnitState } from "../src/game/types";
import { buildArmy, FIXTURE_SEED, freshMatch, fullSweepBot, loadedMatch, openTiles, skirmish, sink } from "./fixtures";

/** Warm-up is generous: the first tick of a match allocates far more than the rest. */
const OPTIONS = { time: 1500, warmupTime: 400 } as const;

/* ------------------------------------------------------------------ */
/* Tick, end to end                                                    */
/* ------------------------------------------------------------------ */

describe("tick — the whole simulation step", () => {
  // Two AI commanders, ten minutes in. The bots fight small wars: around twenty
  // entities, several in flight. This is the realistic row.
  const late = skirmish(600);
  bench(
    "stepMatch — two-bot skirmish at 10 min (realistic)",
    () => {
      stepMatch(late, SIM_DT);
      sink.value = late.state.entities.length;
    },
    OPTIONS
  );

  // There is deliberately no "same tick without bot orders" row here. Two
  // separately simulated matches differ by more than the orders do (the bots
  // diverge, and the resulting states hold different unit counts), so the
  // comparison measured fixture drift, not AI. The cost of thinking is measured
  // directly in the `ai` suite instead, and is about a sixth of the tick.

  const fresh = freshMatch();
  bench(
    "stepMatch — fresh match (2 bases, 6 units)",
    () => {
      stepMatch(fresh, SIM_DT);
      sink.value = fresh.state.entities.length;
    },
    OPTIONS
  );
});

/**
 * Entity-count scaling.
 *
 * Deliberately synthetic: units are spawned on open ground and left idle, on top
 * of a real 300 s skirmish, so the per-entity loops every tick pays (target
 * acquisition, separation, vitals) scale cleanly without live combat noise.
 * Today's matches sit at the low end of this table.
 */
describe("tick — entity-count scaling (synthetic armies on a real skirmish)", () => {
  for (const count of [100, 300, 600]) {
    const match = loadedMatch(count);
    bench(
      `stepMatch — skirmish + ${count} idle units`,
      () => {
        stepMatch(match, SIM_DT);
        sink.value = match.state.entities.length;
      },
      OPTIONS
    );
  }
});

/* ------------------------------------------------------------------ */
/* AI                                                                  */
/* ------------------------------------------------------------------ */

/**
 * `botCommands` returns early while `state.time < bot.nextThinkAt`, which is most
 * ticks. Measuring a fresh controller therefore times the gate, not the
 * commander — a beautiful number that means nothing. Every row here advances the
 * gate first, so the sweep underneath is what is measured.
 */
describe("ai — one commander's full think", () => {
  for (const difficulty of ["easy", "normal", "hard"] as BotDifficulty[]) {
    const match = skirmish(600);
    const bot = fullSweepBot(difficulty);
    bench(
      `thinkAndEnqueue — ${difficulty}, full sweep`,
      () => {
        bot.nextThinkAt = 0;
        sink.value = thinkAndEnqueue(match.state, bot);
      },
      OPTIONS
    );
  }

  // Cost against army size: the sweep filters entities repeatedly and scans for
  // targets, so it is the AI phase most likely to grow with the entity count.
  const crowd = loadedMatch(400);
  const bot = fullSweepBot("normal");
  bench(
    "thinkAndEnqueue — normal, skirmish + 400 idle units",
    () => {
      bot.nextThinkAt = 0;
      sink.value = thinkAndEnqueue(crowd.state, bot);
    },
    OPTIONS
  );

  // The gate itself, for reference: what a throttled tick pays per call.
  const gated = skirmish(600);
  const gatedBot = createBot(0, "normal");
  gatedBot.nextThinkAt = gated.state.time + 5;
  bench(
    "thinkAndEnqueue — throttled tick (gate only)",
    () => {
      sink.value = thinkAndEnqueue(gated.state, gatedBot);
    },
    OPTIONS
  );
});

/* ------------------------------------------------------------------ */
/* Navigation                                                          */
/* ------------------------------------------------------------------ */

describe("navigation", () => {
  const match = skirmish(600);
  const { state, nav } = match;

  bench(
    "rebuildNavGrid — mid-match buildings",
    () => {
      rebuildNavGrid(nav, state.entities);
      sink.value = nav.version;
    },
    OPTIONS
  );

  // Pathing is the one system where a cold cache and a warm one differ by orders
  // of magnitude. Both are measured: the cold row is a click, the warm row is
  // the rest of a column following the same order.
  const ctx = createSimContext(state, nav);
  const movers = state.entities
    .filter(
      (entity): entity is UnitState =>
        entity.category === "unit" && entity.kind !== "gunship" && entity.kind !== "bomber" && entity.kind !== "interceptor"
    )
    .slice(0, 40);
  const map = state.map;
  const farCorner = { x: (map.width - 4) * 64, y: (map.height - 4) * 64 };

  bench(
    "requestPath — 40 ground units, cold cache per call",
    () => {
      let tiles = 0;
      for (const unit of movers) {
        nav.cache.clear();
        setUnitGoal(unit, farCorner, "move");
        requestPath(ctx, unit, farCorner);
        tiles += unit.path.length;
      }
      sink.value = tiles;
    },
    OPTIONS
  );

  // The same orders with the cache left alone: the second and later members of
  // a column asking for a destination another member already computed.
  bench(
    "requestPath — same 40 orders, warm cache",
    () => {
      let tiles = 0;
      for (const unit of movers) {
        setUnitGoal(unit, farCorner, "move");
        requestPath(ctx, unit, farCorner);
        tiles += unit.path.length;
      }
      sink.value = tiles;
    },
    OPTIONS
  );

  // One long route, cold, in isolation. Divide by 100 for the per-path cost the
  // row above amortises.
  bench(
    "findPath — one long corner-to-corner route, cold cache",
    () => {
      nav.cache.clear();
      const path = findPath(nav, { x: 3 * 64, y: 3 * 64 }, { x: (map.width - 5) * 64, y: (map.height - 5) * 64 });
      sink.value = path ? path.length : 0;
    },
    OPTIONS
  );
});

/* ------------------------------------------------------------------ */
/* Vision and the wire                                                 */
/* ------------------------------------------------------------------ */

describe("visibility and snapshots", () => {
  const match = skirmish(600);
  const { state } = match;

  bench(
    "computeTeamVisibility — mid-match units",
    () => {
      sink.value = computeTeamVisibility(state.map, state.entities, 0).length;
    },
    OPTIONS
  );

  bench(
    "createSnapshot — viewer team 0",
    () => {
      sink.value = createSnapshot(state, 0).entities.length;
    },
    OPTIONS
  );

  // The server serialises one snapshot per viewer at 15 Hz; JSON is the actual
  // wire cost, so it belongs next to the snapshot builder.
  const snapshot = createSnapshot(state, 0);
  bench(
    "JSON.stringify — one snapshot (15 Hz, per viewer)",
    () => {
      sink.value = JSON.stringify(snapshot).length;
    },
    OPTIONS
  );
});

/* ------------------------------------------------------------------ */
/* Map generation                                                      */
/* ------------------------------------------------------------------ */

describe("map generation", () => {
  for (const mapId of ["dust-basin", "ashwater-delta"] as const) {
    bench(
      `createMap — ${mapId} (56×44, pools, rocks, spawns)`,
      () => {
        sink.value = createMap(FIXTURE_SEED, mapId).terrain.length;
      },
      OPTIONS
    );
  }
});

/* ------------------------------------------------------------------ */
/* Separation, isolated                                                */
/* ------------------------------------------------------------------ */

describe("separation", () => {
  const match = loadedMatch(300);
  const ctx = createSimContext(match.state, match.nav);
  bench(
    "applySeparation — skirmish + 300 idle units",
    () => {
      applySeparation(ctx, SIM_DT);
      sink.value = match.state.entities.length;
    },
    OPTIONS
  );
});

/* ------------------------------------------------------------------ */
/* Spawning, isolated                                                  */
/* ------------------------------------------------------------------ */

describe("spawning", () => {
  const match = freshMatch();

  bench(
    "openTiles — passable ground scan, radius 1",
    () => {
      sink.value = openTiles(match.state.map, 1).length;
    },
    OPTIONS
  );

  const baseline = match.state.entities.length;
  bench(
    "buildArmy — 100 units placed on open ground",
    () => {
      // Truncate back to the fixture each sample: this measures placing 100
      // units, not a fixture that grows to 100k entities across 50k samples.
      match.state.entities.length = baseline;
      buildArmy(match, 100);
      sink.value = match.state.entities.length - baseline;
    },
    OPTIONS
  );
});
