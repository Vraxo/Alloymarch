/**
 * Shared fixtures for the benchmark suites.
 *
 * Everything here is built from a fixed seed and sized so that two runs on the
 * same machine are directly comparable. Fixtures are constructed at module
 * scope, never inside a `bench()` body: setup cost is not what we are measuring,
 * and a fixture built per iteration would dominate the numbers.
 *
 * The cost of building an army or stepping a match into a realistic state is
 * paid once per file, so the suites deliberately pay it in `simulateInto` and
 * friends rather than in each iteration.
 */
import { createBot, thinkAndEnqueue, type BotController } from "../src/game/ai";
import { SIM_DT } from "../src/game/constants";
import { createMap, TILE_SIZE } from "../src/game/map";
import { createMatch, stepMatch, type Match } from "../src/game/match";
import { createSimContext } from "../src/game/context";
import { createNavGrid, isBlocked } from "../src/game/pathfinding";
import { spawnUnit } from "../src/game/structures";
import type { BotDifficulty, MatchMap, TeamId, UnitKind, Vec2 } from "../src/game/types";

/**
 * A sink for results the compiler would otherwise be free to elide.
 *
 * Benchmarks that compute something and discard it measure the optimiser, not
 * the code. Every suite assigns its result here. Exported so each file shares
 * one instance and nothing can be tree-shaken away per module.
 */
export const sink: { value: number } = { value: 0 };

export const FIXTURE_SEED = 20261205;

/** A regular roster, so "150 units" means a realistic mix rather than 150 tanks. */
export const ARMY_MIX: UnitKind[] = [
  "builder",
  "scout",
  "tank",
  "tank",
  "hover-tank",
  "artillery",
  "heavy-tank",
  "laser-tank",
  "missile-vehicle",
  "combat-engineer",
  "gunship",
  "bomber",
  "interceptor"
];

/** Open, passable tiles that hold at least `radius` clear ground around them. */
export function openTiles(map: MatchMap, radius = 1): Vec2[] {
  const nav = createNavGrid(map);
  const out: Vec2[] = [];
  for (let ty = radius; ty < map.height - radius; ty += 1) {
    for (let tx = radius; tx < map.width - radius; tx += 1) {
      let clear = true;
      for (let oy = -radius; oy <= radius && clear; oy += 1) {
        for (let ox = -radius; ox <= radius; ox += 1) {
          if (isBlocked(nav, tx + ox, ty + oy)) {
            clear = false;
            break;
          }
        }
      }
      if (clear) out.push({ x: tx, y: ty });
    }
  }
  return out;
}

/** World-space centre of a tile. */
export function tileCentre(tile: Vec2): Vec2 {
  return { x: (tile.x + 0.5) * TILE_SIZE, y: (tile.y + 0.5) * TILE_SIZE };
}

/**
 * Fill a match with `count` units split between both commanders, spread across
 * open ground. Units start idle; combat and steering costs show up as soon as
 * they are given orders, which the AI suite does for real.
 */
export function buildArmy(match: Match, count: number): void {
  const spawn = openTiles(match.state.map, 1);
  const ctx = createSimContext(match.state, match.nav);
  for (let index = 0; index < count; index += 1) {
    const ownerId = index % 2;
    const tile = spawn[(index * 7919) % spawn.length];
    const centre = tileCentre(tile);
    const jitter = ((index * 37) % 5) - 2;
    const kind = ARMY_MIX[index % ARMY_MIX.length];
    spawnUnit(ctx, ownerId, kind, centre.x + jitter * 6, centre.y + jitter * 6);
  }
}

/**
 * Run a two-bot skirmish forward until it has `seconds` of match time.
 *
 * This is how the suites get a *realistic* state: pools exhausted or not, armies
 * built, orders in flight, projectiles on the map. A synthetic state with idle
 * units evenly spaced measures nothing that happens in play.
 *
 * Note what this returns: the bots in this build fight a small war. Fifteen
 * minutes of headless play peaks around 60 entities on the field, because units
 * die about as fast as they are produced. That is the real steady state, so
 * `loadedMatch` exists for the stress rows.
 */
export function skirmish(
  seconds: number,
  options: { seed?: number; mapId?: string; difficulty?: BotDifficulty; unitCap?: number } = {}
): Match {
  const seed = options.seed ?? FIXTURE_SEED;
  const difficulty = options.difficulty ?? "normal";
  const match = createMatch({
    seed,
    mapId: options.mapId ?? "dust-basin",
    players: [
      { name: "Crimson AI", team: 0 as TeamId, isBot: true, difficulty },
      { name: "Azure AI", team: 1 as TeamId, isBot: true, difficulty }
    ]
  });
  const bots = [createBot(0, difficulty), createBot(1, difficulty)];
  const targetTicks = Math.round(seconds / SIM_DT);
  for (let tick = 0; tick < targetTicks; tick += 1) {
    if (match.state.phase !== "playing") break;
    if (options.unitCap !== undefined && match.state.entities.length > options.unitCap) break;
    for (const bot of bots) thinkAndEnqueue(match.state, bot);
    stepMatch(match, SIM_DT);
  }
  return match;
}

/**
 * A mid-match state reinforced to a given size.
 *
 * Play never produces a 300-entity game right now, so this is deliberate
 * headroom rather than a snapshot of a real match: the bases, economy and
 * orders come from a genuine 300 s skirmish, then `units` more are spawned
 * across open ground so the per-entity loops have something to chew on. Say so
 * in the row name wherever this is used — it answers "where does the tick stop
 * fitting in 33 ms", not "what does a match cost today".
 */
export function loadedMatch(units: number, seconds = 300): Match {
  const match = skirmish(seconds);
  buildArmy(match, units);
  return match;
}

/** A fresh match with nothing but the starting bases — the cheap end of the curve. */
export function freshMatch(mapId = "dust-basin"): Match {
  return createMatch({
    seed: FIXTURE_SEED,
    mapId,
    players: [
      { name: "Crimson AI", team: 0 as TeamId, isBot: true, difficulty: "normal" },
      { name: "Azure AI", team: 1 as TeamId, isBot: true, difficulty: "normal" }
    ]
  });
}

/**
 * Advance each bot's think gate into the past so the next `thinkAndEnqueue` does
 * a full sweep.
 *
 * `botCommands` returns immediately while `state.time < bot.nextThinkAt`, which
 * is most ticks. A benchmark of `thinkAndEnqueue` against a fresh controller
 * therefore measures the gate (about 100 ns) and not the commander's decisions —
 * a number that looks excellent and tells you nothing.
 */
export function fullSweepBot(difficulty: BotDifficulty): BotController {
  const bot = createBot(0, difficulty);
  bot.nextThinkAt = 0;
  return bot;
}

/** The maps, in the order the menu lists them. */
export const MAP_IDS = ["dust-basin", "rusted-pass", "ember-hollow", "ashwater-delta"] as const;

/** One map per preset, built once for the map suite. */
export const MAPS = MAP_IDS.map((id) => ({ id, map: createMap(FIXTURE_SEED, id) }));
