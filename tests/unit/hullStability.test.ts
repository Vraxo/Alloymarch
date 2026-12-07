import { describe, expect, it } from "vitest";
import { createMatch, stepMatch } from "../../src/game/match";
import { createBot, thinkAndEnqueue } from "../../src/game/ai";
import type { UnitState } from "../../src/game/types";

/**
 * A bot-vs-bot match used as a statistical harness for "do vehicles twitch?".
 *
 * The bug this guards against: group orders were re-issued every bot think,
 * each one wiping every hull's path and re-slotting the formation. Columns
 * spent the match pivoting on the spot, which read as erratic driving.
 */
function watchMatch(): { reversals: number; turnTicks: number } {
  const match = createMatch({ seed: 12, players: [{ name: "a", team: 0 }, { name: "b", team: 1 }] });
  const bots = [createBot(0, "hard"), createBot(1, "hard")];
  const previous = new Map<number, number>();
  const lastTurn = new Map<number, number>();
  let reversals = 0;
  let turnTicks = 0;

  for (let step = 0; step < 30 * 180; step += 1) {
    for (const bot of bots) thinkAndEnqueue(match.state, bot);
    for (const entity of match.state.entities) {
      if (entity.category === "unit") previous.set(entity.id, entity.facing);
    }
    stepMatch(match);
    if (match.state.phase !== "playing") break;
    // Skip the opening build-up; the interesting movement is the fighting.
    if (match.state.time < 60) continue;
    for (const entity of match.state.entities) {
      if (entity.category !== "unit") continue;
      const before = previous.get(entity.id);
      if (before === undefined) continue;
      const delta = Math.atan2(Math.sin(entity.facing - before), Math.cos(entity.facing - before));
      if (Math.abs(delta) < 0.02) continue;
      turnTicks += 1;
      const last = lastTurn.get(entity.id) ?? 0;
      if (last !== 0 && Math.sign(delta) !== Math.sign(last)) reversals += 1;
      lastTurn.set(entity.id, delta);
    }
  }
  return { reversals, turnTicks };
}

describe("hull stability in a live match", () => {
  it("rarely reverses a hull's turn direction", () => {
    const { reversals, turnTicks } = watchMatch();
    expect(turnTicks).toBeGreaterThan(500);
    // Before the fix this sat around 380 reversals per three minutes. Turning
    // back and forth is now the exception (obstacle steering, target swaps)
    // rather than the steady state.
    expect(reversals).toBeLessThan(turnTicks * 0.06);
  });

  it("keeps aim independent of the hull heading", () => {
    const match = createMatch({ seed: 3, players: [{ name: "a", team: 0 }, { name: "b", team: 1 }] });
    const bots = [createBot(0, "normal"), createBot(1, "normal")];
    let diverged = 0;
    for (let step = 0; step < 30 * 90; step += 1) {
      for (const bot of bots) thinkAndEnqueue(match.state, bot);
      stepMatch(match);
      if (match.state.phase !== "playing") break;
      for (const entity of match.state.entities) {
        if (entity.category !== "unit") continue;
        const unit = entity as UnitState;
        const spread = Math.abs(Math.atan2(Math.sin(unit.aim - unit.facing), Math.cos(unit.aim - unit.facing)));
        if (spread > 0.5) diverged += 1;
      }
    }
    // Units do shoot away from their nose — proof the two angles are separate.
    expect(diverged).toBeGreaterThan(0);
  });
});
