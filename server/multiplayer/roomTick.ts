import { botCommands } from "../../src/game/ai";
import { SIM_DT } from "../../src/game/constants";
import { stepMatch } from "../../src/game/match";
import type { SimEvent } from "../../src/game/types";
import type { Room } from "../core/types";

/**
 * One room's simulation step.
 *
 * This lives outside `MatchServer` because it is the part of the server that
 * has to be *deterministic*, and the part a browser can disagree with. Isolating
 * it means a test can drive the exact code the server runs — accumulator
 * batching, bot scheduling, fixed-step `stepMatch` — and compare its `hashMatch`
 * against a bare `createMatch` loop. If those two ever drift, a live match
 * desyncs, and that is the one failure this game cannot repair after the fact.
 *
 * It is deliberately pure-ish: it mutates the room it is given and returns what
 * happened, but it reads no clock and touches no socket. `MatchServer` owns the
 * clock and the broadcast.
 */

/** Longest catch-up a single tick may simulate. */
export const MAX_CATCHUP_SECONDS = 0.25;

/**
 * Most fixed steps one tick may run.
 *
 * A server that stalls — a long GC pause, a suspended laptop — must not try to
 * replay the whole gap in one go: eight steps is 266 ms of simulation, and
 * beyond that the match is behind and dropping frames is the honest answer.
 */
export const MAX_STEPS_PER_TICK = 8;

export interface RoomAdvance {
  /** Fixed steps actually run. Zero when the room is not playing. */
  steps: number;
  /** Events raised across those steps, oldest first. */
  events: SimEvent[];
}

export function advanceRoom(room: Room, elapsedSeconds: number): RoomAdvance {
  const advance: RoomAdvance = { steps: 0, events: [] };
  if (!room.match || room.status !== "playing") return advance;

  const elapsed = Math.min(Math.max(elapsedSeconds, 0), MAX_CATCHUP_SECONDS);
  room.accumulator += elapsed;

  while (room.accumulator >= SIM_DT && advance.steps < MAX_STEPS_PER_TICK) {
    runBots(room);
    advance.events.push(...stepMatch(room.match, SIM_DT));
    room.accumulator -= SIM_DT;
    advance.steps += 1;
  }

  return advance;
}

/**
 * Bots think at the top of every fixed step, not on a wall clock of their own.
 *
 * This is load-bearing for determinism: the bot's decisions are a function of
 * the state it sees, so a replay that schedules them at the same ticks reaches
 * the same match. `botCommands` throttles itself through `nextThinkAt`.
 */
function runBots(room: Room): void {
  if (!room.match || room.bots.length === 0) return;
  const state = room.match.state;
  if (state.phase !== "playing") return;
  for (const bot of room.bots) {
    for (const command of botCommands(state, bot)) {
      state.commandQueue.push({ ...command, tick: state.tick + 1 });
    }
  }
}
