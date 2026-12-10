/**
 * Shared fixtures for the benchmark suites.
 *
 * Everything here is built from a fixed seed and sized so that two runs on the
 * same machine are directly comparable. Fixtures are constructed at module
 * scope, never inside a `bench()` body: setup cost is not what we are measuring,
 * and a fixture built per iteration would dominate the numbers.
 *
 * The cost of building an army or stepping a match into a realistic state is
 * paid once per file, so the suites pay it in `skirmish`/`loadedMatch` at module
 * scope rather than in each iteration. Army building itself lives in
 * `src/game/army.ts`, because the in-app frame capture needs the same thing.
 */
import { createBot, thinkAndEnqueue, type BotController } from "../src/game/ai";
import { buildArmy } from "../src/game/army";
import { SIM_DT } from "../src/game/constants";
import { createMap } from "../src/game/map";
import { createMatch, stepMatch, type Match } from "../src/game/match";
import type { BotDifficulty, TeamId } from "../src/game/types";

/**
 * A sink for results the compiler would otherwise be free to elide.
 *
 * Benchmarks that compute something and discard it measure the optimiser, not
 * the code. Every suite assigns its result here. Exported so each file shares
 * one instance and nothing can be tree-shaken away per module.
 */
export const sink: { value: number } = { value: 0 };

export const FIXTURE_SEED = 20261205;

/** Shared with the in-app capture; see `src/game/army.ts` for why it lives there. */
export { ARMY_MIX, buildArmy, openTiles, tileCentre } from "../src/game/army";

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
