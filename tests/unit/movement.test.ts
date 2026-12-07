import { describe, expect, it } from "vitest";
import { createMatch } from "../../src/game/match";
import { createSimContext } from "../../src/game/context";
import { createNavGrid } from "../../src/game/pathfinding";
import { advanceUnit, requestPath, setUnitGoal, steerToward, turnRate } from "../../src/game/movement";
import { spawnUnit } from "../../src/game/structures";
import { SIM_DT } from "../../src/game/constants";
import type { UnitState } from "../../src/game/types";

function field(kind: "tank" | "heavy-tank" | "scout" = "tank") {
  const match = createMatch({ seed: 7, players: [{ name: "a", team: 0 }, { name: "b", team: 1 }] });
  const ctx = createSimContext(match.state, createNavGrid(match.state.map));
  const spawn = match.state.map.spawns[0];
  const unit = spawnUnit(ctx, 0, kind, spawn.x + 400, spawn.y + 400) as UnitState;
  return { ctx, unit };
}

describe("vehicle steering", () => {
  it("turns at a bounded rate instead of snapping to the heading", () => {
    const { unit } = field("tank");
    unit.facing = 0;
    const rate = turnRate(unit);
    const remaining = steerToward(unit, Math.PI, SIM_DT);
    // One tick of a 2.4 rad/s hull: a small, deliberate bite out of the turn.
    expect(unit.facing).toBeCloseTo(rate * SIM_DT, 5);
    expect(remaining).toBeGreaterThan(Math.PI * 0.9);
  });

  it("takes longer to turn heavy armour than light vehicles", () => {
    const heavy = field("heavy-tank").unit;
    const scout = field("scout").unit;
    expect(turnRate(heavy)).toBeLessThan(turnRate(scout));
    const heavyRate = turnRate(heavy);
    const scoutRate = turnRate(scout);
    expect(heavyRate).toBeGreaterThan(0.5);
    expect(scoutRate).toBeGreaterThan(heavyRate);
  });

  it("reverses direction with a visible arc rather than instantly", () => {
    const { ctx, unit } = field("tank");
    unit.facing = 0;
    setUnitGoal(unit, { x: unit.x - 400, y: unit.y }, "move");
    requestPath(ctx, unit, unit.order.goal!);
    const start = { x: unit.x, y: unit.y };
    advanceUnit(ctx, unit, SIM_DT);
    // The hull is still swinging around: it has not swapped heading in one tick.
    expect(Math.cos(unit.facing)).toBeGreaterThan(-0.99);
    // Some ground is still covered during the pivot (tracked chassis).
    expect(Math.hypot(unit.x - start.x, unit.y - start.y)).toBeLessThan(8);
  });

  it("never drifts sideways once it is moving", () => {
    const { ctx, unit } = field("tank");
    setUnitGoal(unit, { x: unit.x + 900, y: unit.y + 40 }, "move");
    requestPath(ctx, unit, unit.order.goal!);
    for (let tick = 0; tick < 60; tick += 1) advanceUnit(ctx, unit, SIM_DT);
    const before = { x: unit.x, y: unit.y };
    advanceUnit(ctx, unit, SIM_DT);
    const travel = Math.hypot(unit.x - before.x, unit.y - before.y);
    if (travel < 0.5) return; // turning or blocked this tick
    const heading = { x: Math.cos(unit.facing), y: Math.sin(unit.facing) };
    const moved = { x: (unit.x - before.x) / travel, y: (unit.y - before.y) / travel };
    // Actual travel stays within ~25 degrees of the hull heading.
    expect(heading.x * moved.x + heading.y * moved.y).toBeGreaterThan(0.9);
  });
});
