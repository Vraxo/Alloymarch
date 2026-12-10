import { describe, expect, it } from "vitest";
import { createMatch } from "../../src/game/match";
import { createSimContext } from "../../src/game/context";
import { createNavGrid } from "../../src/game/pathfinding";
import { advanceUnit } from "../../src/game/movement";
import { spawnUnit } from "../../src/game/structures";
import { applyCommand } from "../../src/game/commands";
import { SIM_DT } from "../../src/game/constants";
import { TERRAIN_GROUND } from "../../src/game/types";
import type { UnitState } from "../../src/game/types";

/**
 * The scenario the commander reports: clicking a new destination over and over
 * while the column is already moving. `movement.test.ts` covers the steering
 * curve in isolation; this drives the real command path, so the same-order
 * short-circuit, the formation offsets and the path requests are all in play.
 */
function openField() {
  const match = createMatch({ seed: 11, players: [{ name: "a", team: 0 }, { name: "b", team: 1 }] });
  const state = match.state;
  // Flat and empty: these hulls must never be blocked, so any pause measured
  // here is the steering curve's fault and not the terrain's.
  state.map.terrain.fill(TERRAIN_GROUND);
  state.entities = state.entities.filter((e) => e.category === "unit" || e.kind === "command-center");
  const ctx = createSimContext(state, createNavGrid(state.map));
  const unit = spawnUnit(ctx, 0, "tank", 1400, 1400) as UnitState;
  return { state, ctx, unit };
}

function tick(ctx: ReturnType<typeof createSimContext>, unit: UnitState): number {
  const x0 = unit.x;
  const y0 = unit.y;
  ctx.state.time += SIM_DT;
  advanceUnit(ctx, unit, SIM_DT);
  return Math.hypot(unit.x - x0, unit.y - y0);
}

describe("re-targeting a moving column", () => {
  it("never stands still through a string of re-clicked destinations", () => {
    const { state, ctx, unit } = openField();
    const tile = state.map.tileSize;
    const spots: Array<[number, number]> = [
      [16, 8],
      [8, 16],
      [20, 20],
      [6, 6],
      [24, 10],
      [10, 24],
    ];

    let longestStall = 0;
    let currentStall = 0;
    for (const [tx, ty] of spots) {
      applyCommand(state, {
        playerId: 0,
        type: "move",
        unitIds: [unit.id],
        x: tx * tile,
        y: ty * tile,
        attackMove: false,
      });
      for (let i = 0; i < 12; i += 1) {
        currentStall = tick(ctx, unit) < 0.05 ? currentStall + 1 : 0;
        longestStall = Math.max(longestStall, currentStall);
      }
    }

    // The report is "pauses for half a second", which is 15 ticks. The old grip
    // curve produced 11 in a row here; a tick or two of settling is tolerable,
    // a visible halt is not.
    expect(longestStall).toBeLessThan(6);
  });
});
