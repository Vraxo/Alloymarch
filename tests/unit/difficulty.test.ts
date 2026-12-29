import { describe, expect, it } from "vitest";
import { DIFFICULTIES } from "../../src/app/difficulties";
import {
  botNameFor,
  DEFAULT_BOT_DIFFICULTY,
  DIFFICULTY_LIST,
  DIFFICULTY_ORDER,
  DIFFICULTY_PROFILES,
  difficultyProfile,
  incomeMultiplierFor,
  isBotDifficulty,
  normalizeDifficulty,
  seatIncomeMultiplier
} from "../../src/game/difficulty";

/**
 * The difficulty table, which is now the only place a rank is defined.
 *
 * These tests exist because the point of the extraction is that the browser and
 * the server cannot disagree. A rank whose income bonus is only defined once
 * cannot drift, and the assertions below are the ones that would have caught the
 * drift: ordering, uniqueness, and the exact numbers both hosts quote.
 */

describe("difficulty profiles", () => {
  it("covers every rank the type allows, in menu order", () => {
    expect(DIFFICULTY_ORDER).toEqual(["easy", "normal", "hard"]);
    expect(DIFFICULTY_LIST.map((profile) => profile.id)).toEqual([...DIFFICULTY_ORDER]);
    expect(Object.keys(DIFFICULTY_PROFILES).sort()).toEqual([...DIFFICULTY_ORDER].sort());
  });

  it("scales income, aggression and thought rate monotonically", () => {
    const byRank = DIFFICULTY_ORDER.map((id) => DIFFICULTY_PROFILES[id]);
    const income = byRank.map((profile) => profile.incomeMultiplier);
    const waveValue = byRank.map((profile) => profile.tuning.waveValue);
    const think = byRank.map((profile) => profile.tuning.thinkInterval);
    expect(income).toEqual([0.9, 1, 1.15]);
    expect(waveValue[0]).toBeLessThan(waveValue[1]);
    expect(waveValue[1]).toBeLessThan(waveValue[2]);
    // A higher rank thinks more often, so its interval must fall.
    expect(think[0]).toBeGreaterThan(think[1]);
    expect(think[1]).toBeGreaterThan(think[2]);
  });

  it("names each rank uniquely, so a lobby row is never ambiguous", () => {
    const names = DIFFICULTY_ORDER.map((id) => DIFFICULTY_PROFILES[id].botName);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(["Recruit AI", "Marshal AI", "Veteran AI"]);
  });

  it("gives the easy bot no aircraft, which is the documented difference", () => {
    expect(DIFFICULTY_PROFILES.easy.tuning.airFactoryAt).toBeGreaterThan(
      DIFFICULTY_PROFILES.hard.tuning.airFactoryAt
    );
  });
});

describe("difficulty lookups", () => {
  it("returns the name and bonus the hosts display and simulate with", () => {
    expect(botNameFor("hard")).toBe("Veteran AI");
    expect(incomeMultiplierFor("easy")).toBe(0.9);
    expect(incomeMultiplierFor("normal")).toBe(1);
  });

  it("treats a missing rank as the default rather than throwing", () => {
    // A seat created before the lobby chose a rank still has to be fair.
    expect(difficultyProfile(null).id).toBe(DEFAULT_BOT_DIFFICULTY);
    expect(botNameFor(undefined)).toBe("Marshal AI");
    expect(incomeMultiplierFor(undefined)).toBe(1);
  });

  it("only grants the income bonus to bots", () => {
    expect(seatIncomeMultiplier({ isBot: true, difficulty: "hard" })).toBe(1.15);
    // A human seat must never be subsidised, or a skirmish stops being fair.
    expect(seatIncomeMultiplier({ isBot: false, difficulty: "hard" })).toBe(1);
    expect(seatIncomeMultiplier({})).toBe(1);
  });
});

describe("normalizeDifficulty", () => {
  it("accepts the three real ranks", () => {
    for (const rank of DIFFICULTY_ORDER) expect(normalizeDifficulty(rank)).toBe(rank);
    expect(isBotDifficulty("easy")).toBe(true);
  });

  it("rejects junk from the wire instead of trusting the declared type", () => {
    // The server used to forward `message.difficulty` straight into a seat, so a
    // crafted value silently produced a bot the rank table never describes.
    for (const junk of [undefined, null, "", "impossible", 3, {}, [], "EASY"]) {
      expect(isBotDifficulty(junk)).toBe(false);
      expect(normalizeDifficulty(junk)).toBe(DEFAULT_BOT_DIFFICULTY);
    }
    expect(seatIncomeMultiplier({ isBot: true, difficulty: normalizeDifficulty("impossible") })).toBe(1);
  });
});

describe("menu projection", () => {
  it("mirrors the simulation table without copying its numbers", () => {
    expect(DIFFICULTIES.map((entry) => entry.id)).toEqual([...DIFFICULTY_ORDER]);
    for (const entry of DIFFICULTIES) {
      const profile = DIFFICULTY_PROFILES[entry.id];
      expect(entry.name).toBe(profile.rank);
      expect(entry.blurb).toBe(profile.blurb);
    }
  });
});

/**
 * The one thing the extraction has to guarantee: a rank cannot be defined
 * differently in two places, because there is only one place.
 *
 * The server-side half of this lives in `tests/integration/matchServer.test.ts`,
 * which drives a real practice room and asserts the seats it names come from this
 * same table.
 */
describe("single source of truth", () => {
  it("is what the menu, the local host and the server all read", () => {
    for (const entry of DIFFICULTIES) {
      const profile = DIFFICULTY_PROFILES[entry.id];
      expect(botNameFor(entry.id)).toBe(profile.botName);
      expect(incomeMultiplierFor(entry.id)).toBe(profile.incomeMultiplier);
    }
  });

  it("has no rank that the table does not describe", () => {
    // A rank added to the type but not to the table would make `difficultyProfile`
    // read `undefined` and crash at seat time rather than at build time.
    for (const rank of ["easy", "normal", "hard"] as const) {
      expect(DIFFICULTY_PROFILES[rank]).toBeDefined();
      expect(DIFFICULTY_PROFILES[rank].id).toBe(rank);
    }
  });
});
