import { describe, expect, it } from "vitest";
import { advanceRoom, MAX_STEPS_PER_TICK } from "../../server/multiplayer/roomTick";
import type { Room } from "../../server/core/types";
import { createBot, botCommands } from "../../src/game/ai";
import { SIM_DT } from "../../src/game/constants";
import { createMatch, stepMatch, type Match } from "../../src/game/match";
import { hashMatch } from "../../src/game/rng";
import type { BotController } from "../../src/game/ai";
import type { BotDifficulty, TeamId } from "../../src/game/types";

/**
 * Server and simulation must agree, tick for tick.
 *
 * `determinism.test.ts` proves that *a* match replays into itself. That is
 * necessary but not sufficient, because the thing that actually plays a match
 * online is not a bare `createMatch` loop — it is `advanceRoom`, which batches
 * wall-clock elapsed time into fixed steps, clamps catch-up, and schedules unit
 * AI between steps. If that wrapper ever changes the sequence of steps or when a
 * bot thinks, two players see different matches and the server has no way to
 * reconcile them.
 *
 * So these tests compare the *implementation the server runs* against a plain
 * `stepMatch` loop fed the same seed and the same bots. Both forks are driven to
 * the same tick, and `hashMatch` must agree.
 */

const SEED = 0x51ce_9a11;
const MAP_ID = "dust-basin";
const FOG = "basic" as const;

const SEATS: { name: string; team: TeamId; slot: number; difficulty: BotDifficulty | null }[] = [
  { name: "Vanguard", team: 0, slot: 0, difficulty: null },
  { name: "Marshal AI", team: 1, slot: 1, difficulty: "normal" }
];

function newMatch(seed = SEED): Match {
  return createMatch({
    seed,
    mapId: MAP_ID,
    fogMode: FOG,
    players: SEATS.map((seat) => ({
      name: seat.name,
      team: seat.team,
      spawnSlot: seat.slot,
      isBot: seat.difficulty !== null,
      difficulty: seat.difficulty ?? undefined
    }))
  });
}

/**
 * Fresh bot controllers.
 *
 * A `BotController` carries mutable state (`nextThinkAt`, `reservedPools`), so
 * each fork needs its own. Sharing them makes the second fork read a think
 * timer the first already advanced, and the two disagree for a reason that has
 * nothing to do with the code under test.
 */
function makeBots(): BotController[] {
  return SEATS.flatMap((seat, playerId) =>
    seat.difficulty === null ? [] : [createBot(playerId, seat.difficulty)]
  );
}

/** A room shaped exactly as `MatchServer.startRoom` builds one. */
function newRoom(seed = SEED): { room: Room; bots: BotController[] } {
  const bots = makeBots();
  const room: Room = {
    id: "room-under-test",
    code: "TEST",
    practice: false,
    fogMode: FOG,
    mapId: MAP_ID,
    players: SEATS.map((seat, playerId) => ({
      playerId,
      name: seat.name,
      team: seat.team,
      spawnSlot: seat.slot,
      isBot: seat.difficulty !== null,
      difficulty: seat.difficulty,
      resumeToken: seat.difficulty === null ? `token-${playerId}` : null,
      clientId: seat.difficulty === null ? `client-${playerId}` : null,
      disconnectedAt: null
    })),
    match: newMatch(seed),
    status: "playing",
    createdAt: 0,
    lastUpdate: 0,
    accumulator: 0,
    snapshotAccumulator: 0,
    pendingEvents: [],
    bots,
    finishedAt: null,
    startedAt: 0
  };
  return { room, bots };
}

/** One bare fixed step, with bots thinking at the top — the reference loop. */
function stepPlain(match: Match, bots: BotController[]): void {
  const state = match.state;
  if (state.phase !== "playing") return;
  for (const bot of bots) {
    for (const command of botCommands(state, bot)) {
      state.commandQueue.push({ ...command, tick: state.tick + 1 });
    }
  }
  stepMatch(match, SIM_DT);
}

/**
 * Drive both forks to `target` ticks, each at its own pace.
 *
 * They are stepped independently and the loop keeps going until both have
 * arrived, because the room's accumulator can round a step away on a given
 * call — which is exactly the sort of thing this test is here to notice.
 */
function driveTo(room: Room, plain: Match, plainBots: BotController[], target: number): void {
  let guard = 0;
  while (room.match!.state.tick < target || plain.state.tick < target) {
    if (room.match!.state.tick < target) advanceRoom(room, SIM_DT);
    if (plain.state.tick < target) stepPlain(plain, plainBots);
    guard += 1;
    if (guard > target * 4 + 100) throw new Error("simulation stopped advancing");
  }
}

describe("server and standalone simulation agree", () => {
  it("reaches the same hash as a bare fixed-step loop", () => {
    const { room } = newRoom();
    const plain = newMatch();

    driveTo(room, plain, makeBots(), 600);

    // A fixture that never fought would pass whether or not the two forks
    // agree, so hold it to having actually produced a battle.
    expect(room.match!.state.tick).toBe(600);
    expect(plain.state.tick).toBe(600);
    expect(room.match!.state.entities.length).toBeGreaterThan(4);
    expect(hashMatch(room.match!.state)).toBe(hashMatch(plain.state));
  });

  it("keeps agreeing across a longer match, not just the opening skirmish", () => {
    const { room } = newRoom(SEED ^ 0x2f);
    const plain = newMatch(SEED ^ 0x2f);

    driveTo(room, plain, makeBots(), 1800);

    expect(hashMatch(room.match!.state)).toBe(hashMatch(plain.state));
    // Units were ordered about and casualties were taken; otherwise this is a
    // very long test of two idle bases.
    const state = room.match!.state;
    const stats = state.players.reduce(
      (total, player) => total + player.stats.unitsBuilt + player.stats.kills,
      0
    );
    expect(stats).toBeGreaterThan(0);
  });

  it("does not change the match when the same time arrives in batches", () => {
    /*
     * A real server never gets a clean 1/30 s. `tick()` sees whatever the
     * event loop hands it — 0.25 s after a pause, 4 ms on a fast frame — and
     * `advanceRoom` turns that into zero, one or eight fixed steps. The match
     * must not care: time in, same ticks out, same result.
     */
    const batched = newRoom().room;
    const steady = newRoom().room;

    const target = 450;

    // Batched: a quarter second at a time, which is the catch-up clamp and so
    // the largest amount any one call may convert.
    let stepsLargest = 0;
    while (batched.match!.state.tick < target) {
      const advance = advanceRoom(batched, 0.25);
      stepsLargest = Math.max(stepsLargest, advance.steps);
    }

    // Steady: exactly one step's worth of time each call.
    while (steady.match!.state.tick < target) advanceRoom(steady, SIM_DT);

    // The batching branch was genuinely exercised, not skipped by rounding.
    expect(stepsLargest).toBeGreaterThan(1);
    expect(stepsLargest).toBeLessThanOrEqual(MAX_STEPS_PER_TICK);

    const arrived = batched.match!.state.tick;
    expect(arrived).toBeGreaterThanOrEqual(target);
    while (steady.match!.state.tick < arrived) advanceRoom(steady, SIM_DT);

    expect(steady.match!.state.tick).toBe(arrived);
    expect(hashMatch(batched.match!.state)).toBe(hashMatch(steady.match!.state));
  });

  it("treats a paused room as stopped, and a huge stall as bounded", () => {
    const { room } = newRoom();
    advanceRoom(room, SIM_DT);
    const before = room.match!.state.tick;

    // A tab in the background hands the server ten seconds at once; the clamp
    // means eight steps, not three hundred.
    const advance = advanceRoom(room, 10);
    expect(advance.steps).toBeLessThanOrEqual(MAX_STEPS_PER_TICK);
    expect(room.match!.state.tick - before).toBeLessThanOrEqual(MAX_STEPS_PER_TICK);

    // A room that is not playing does not simulate at all, and does not carry
    // the unspent time forward to burst once play resumes.
    room.status = "finished";
    const frozen = room.match!.state.tick;
    expect(advanceRoom(room, 0.25).steps).toBe(0);
    expect(room.match!.state.tick).toBe(frozen);
  });
});
