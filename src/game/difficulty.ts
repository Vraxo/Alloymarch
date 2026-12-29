import type { BotDifficulty, UnitKind } from "./types";

/**
 * What a difficulty rank *is*.
 *
 * One rank used to be spelled three ways: the menu list carried its display
 * name, the local host computed its income bonus, and the match server
 * recomputed both when seating a bot. Nothing joined them, so a tweak to the
 * Veteran economy could land in a skirmish while online play kept the old
 * numbers — the exact kind of drift a shared simulation is supposed to make
 * impossible.
 *
 * This table is the single answer for the browser, the headless simulator and
 * the authoritative server. It lives in `src/game` because income is a rule: a
 * bot's bonus changes what the match does, so both halves of a networked game
 * have to agree on it, and only the simulation layer is guaranteed to be
 * identical on both sides.
 */

/** Ranks in menu order, weakest first. */
export const DIFFICULTY_ORDER = ["easy", "normal", "hard"] as const satisfies readonly BotDifficulty[];

export const DEFAULT_BOT_DIFFICULTY: BotDifficulty = "normal";

/** Per-rank behaviour of the skirmish AI. See `src/game/ai.ts` for how it is used. */
export interface BotTuning {
  thinkInterval: number;
  builders: number;
  extractors: number;
  waveValue: number;
  waveDelay: number;
  /** Seconds before the bot is willing to probe with a small force. */
  firstAttackAt: number;
  upgradeBudget: number;
  airFactoryAt: number;
  composition: UnitKind[];
}

export interface DifficultyProfile {
  id: BotDifficulty;
  /** Rank as the menu spells it. */
  rank: string;
  /** Name a seated bot carries in a lobby, on the results screen and in replays. */
  botName: string;
  blurb: string;
  /**
   * Credits income multiplier granted to a bot of this rank. `1` means the same
   * economy as a human; a weaker bot is subsidised rather than handicapped in
   * its rules knowledge, which keeps its orders legible.
   */
  incomeMultiplier: number;
  tuning: BotTuning;
}

export const DIFFICULTY_PROFILES: Record<BotDifficulty, DifficultyProfile> = {
  easy: {
    id: "easy",
    rank: "RECRUIT",
    botName: "Recruit AI",
    blurb: "Slow build-up, small waves, forgiving economy.",
    incomeMultiplier: 0.9,
    tuning: {
      thinkInterval: 1.1,
      builders: 2,
      extractors: 2,
      waveValue: 1400,
      waveDelay: 26,
      firstAttackAt: 100,
      upgradeBudget: 2600,
      airFactoryAt: 9999,
      composition: ["tank", "tank", "hover-tank", "scout"]
    }
  },
  normal: {
    id: "normal",
    rank: "MARSHAL",
    botName: "Marshal AI",
    blurb: "Balanced expansion, timed armoured pushes.",
    incomeMultiplier: 1,
    tuning: {
      thinkInterval: 0.65,
      builders: 3,
      extractors: 3,
      waveValue: 1800,
      waveDelay: 20,
      firstAttackAt: 75,
      upgradeBudget: 2200,
      airFactoryAt: 210,
      composition: ["tank", "hover-tank", "artillery", "tank", "heavy-tank", "missile-vehicle"]
    }
  },
  hard: {
    id: "hard",
    rank: "VETERAN",
    botName: "Veteran AI",
    blurb: "Fast tech, heavier income, relentless attacks.",
    incomeMultiplier: 1.15,
    tuning: {
      thinkInterval: 0.45,
      builders: 4,
      extractors: 4,
      waveValue: 2400,
      waveDelay: 14,
      firstAttackAt: 55,
      upgradeBudget: 1700,
      airFactoryAt: 150,
      composition: ["tank", "heavy-tank", "hover-tank", "artillery", "laser-tank", "heavy-tank", "missile-vehicle"]
    }
  }
};

/** Ranks as a list, for menus that iterate them. */
export const DIFFICULTY_LIST: readonly DifficultyProfile[] = DIFFICULTY_ORDER.map(
  (difficulty) => DIFFICULTY_PROFILES[difficulty]
);

export function isBotDifficulty(value: unknown): value is BotDifficulty {
  return value === "easy" || value === "normal" || value === "hard";
}

/**
 * Sanitise an untrusted rank — a socket payload, a URL parameter.
 *
 * Unlike `normalizeFogMode`, an unknown rank is a client bug rather than a
 * preference, so it silently becomes `normal`: the match is still fair, because
 * the server applies the same fallback to both the seat and the bot it builds.
 */
export function normalizeDifficulty(value: unknown): BotDifficulty {
  return isBotDifficulty(value) ? value : DEFAULT_BOT_DIFFICULTY;
}

export function difficultyProfile(difficulty: BotDifficulty | null | undefined): DifficultyProfile {
  return DIFFICULTY_PROFILES[normalizeDifficulty(difficulty)];
}

/** Income multiplier a seat of this rank should be created with. */
export function incomeMultiplierFor(difficulty: BotDifficulty | null | undefined): number {
  return difficultyProfile(difficulty).incomeMultiplier;
}

/**
 * Income multiplier for one roster entry.
 *
 * A human seat is always `1`: the bonus exists to make a bot's *economy* match
 * the aggression of its rank, and applying it to a player would silently change
 * a fair match into a handicap. Both hosts build their roster through this
 * function so a lobby can never disagree with a skirmish about what "Veteran"
 * pays.
 */
export function seatIncomeMultiplier(seat: { isBot?: boolean; difficulty?: BotDifficulty | null }): number {
  return seat.isBot ? incomeMultiplierFor(seat.difficulty) : 1;
}

/** Display name for an AI commander of this rank. */
export function botNameFor(difficulty: BotDifficulty | null | undefined): string {
  return difficultyProfile(difficulty).botName;
}
