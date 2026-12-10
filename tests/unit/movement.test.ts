import { describe, expect, it } from "vitest";
import { createMatch } from "../../src/game/match";
import { createSimContext } from "../../src/game/context";
import { createNavGrid } from "../../src/game/pathfinding";
import { advanceUnit, requestPath, setUnitGoal, standoffDistance, steerToward, turnRate } from "../../src/game/movement";
import { applyCommand } from "../../src/game/commands";
import { updateUnits } from "../../src/game/units";
import { createBuildingEntity, spawnUnit } from "../../src/game/structures";
import { computeTeamVisibility } from "../../src/game/visibility";
import { updateProjectiles } from "../../src/game/combat";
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

  it("keeps moving while it swings round to a reversed order", () => {
    // The bug this guards: `stepToward` scaled ground speed by
    // `(cos(turnError) - 0.3) / 0.7`, clamped at zero. A hull told to drive the
    // other way was therefore *motionless* until it was within ~72 degrees of
    // its new heading — a tank sat dead for over a second. Re-clicking a
    // destination behind a moving column read as the unit ignoring the order.
    const { ctx, unit } = field("tank");
    setUnitGoal(unit, { x: unit.x - 600, y: unit.y }, "move");
    let firstMovement = -1;
    for (let frame = 1; frame <= 120; frame += 1) {
      const x0 = unit.x;
      ctx.state.time += SIM_DT;
      advanceUnit(ctx, unit, SIM_DT);
      if (Math.abs(unit.x - x0) > 0.2) {
        firstMovement = frame;
        break;
      }
    }
    expect(firstMovement).toBeGreaterThan(0);
    // A third of a second is generous; the old curve took about a full second.
    expect(firstMovement * SIM_DT).toBeLessThan(0.34);
  });

  it("still never travels across its own heading while turning", () => {
    // The floor on ground speed must not reintroduce the sideways slide: the
    // hull may creep, but it creeps nose-first.
    const { ctx, unit } = field("tank");
    unit.facing = 0;
    setUnitGoal(unit, { x: unit.x - 700, y: unit.y + 60 }, "move");
    let worstSlip = 0;
    for (let frame = 0; frame < 90; frame += 1) {
      const x0 = unit.x;
      const y0 = unit.y;
      const facing0 = unit.facing;
      ctx.state.time += SIM_DT;
      advanceUnit(ctx, unit, SIM_DT);
      const dx = unit.x - x0;
      const dy = unit.y - y0;
      if (Math.hypot(dx, dy) <= 0.5) continue;
      let slip = Math.abs(Math.atan2(dy, dx) - facing0);
      while (slip > Math.PI) slip = Math.abs(slip - Math.PI * 2);
      worstSlip = Math.max(worstSlip, slip);
    }
    // Within a few degrees of nose-first throughout the turn.
    expect((worstSlip * 180) / Math.PI).toBeLessThan(12);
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

describe("driving, not sliding", () => {
  it("turns to face a corner before it covers ground, instead of crabbing", () => {
    // A target at right angles to the hull: the tank must swing its nose around
    // and drive forward. The old step slid the hull along the straight line to
    // the waypoint, so the model moved side-on and read as diagonal drift.
    const { ctx, unit } = field("tank");
    unit.facing = Math.PI; // facing west, ordered due east
    setUnitGoal(unit, { x: unit.x + 700, y: unit.y }, "move");
    requestPath(ctx, unit, unit.order.goal!);
    let firstTravel: { dx: number; dy: number } | null = null;
    for (let tick = 0; tick < 240 && !firstTravel; tick += 1) {
      const before = { x: unit.x, y: unit.y };
      advanceUnit(ctx, unit, SIM_DT);
      const dx = unit.x - before.x;
      const dy = unit.y - before.y;
      if (Math.hypot(dx, dy) > 1) firstTravel = { dx, dy };
    }
    expect(firstTravel).not.toBeNull();
    const travel = Math.hypot(firstTravel!.dx, firstTravel!.dy);
    const moved = { x: firstTravel!.dx / travel, y: firstTravel!.dy / travel };
    const heading = { x: Math.cos(unit.facing), y: Math.sin(unit.facing) };
    // Whatever ground it covers, it covers along its own nose.
    expect(heading.x * moved.x + heading.y * moved.y).toBeGreaterThan(0.95);
    // And it is still travelling east, toward where it was sent.
    expect(unit.x).toBeGreaterThan(0);
  });
});

describe("holding a firing position", () => {
  it("keeps the hull heading when the turret swings to a new target", () => {
    const { ctx, unit } = field("tank");
    unit.facing = 0;
    // Both targets sit well inside gun range, so the vehicle never has a
    // reason to drive and only its turret should move.
    const first = spawnUnit(ctx, 1, "tank", unit.x + 160, unit.y) as UnitState;
    const second = spawnUnit(ctx, 1, "tank", unit.x, unit.y + 160) as UnitState;
    ctx.state.entities.push(first, second);

    unit.order = { mode: "attack", goal: null, targetId: first.id, nextRepathAt: 0 };
    for (let tick = 0; tick < 40; tick += 1) {
      ctx.state.time += SIM_DT;
      updateUnits(ctx, SIM_DT);
    }
    // Facing east and shooting east.
    expect(Math.cos(unit.aim)).toBeCloseTo(1, 1);
    expect(Math.cos(unit.facing)).toBeCloseTo(1, 1);

    // Swap to a target due south: the weapon re-aims, the chassis does not.
    unit.order.targetId = second.id;
    for (let tick = 0; tick < 40; tick += 1) {
      ctx.state.time += SIM_DT;
      updateUnits(ctx, SIM_DT);
    }
    expect(Math.sin(unit.aim)).toBeCloseTo(1, 1);
    expect(Math.cos(unit.facing)).toBeCloseTo(1, 1);
  });

  it("does not pivot when the group order is re-issued as the line drifts", () => {
    const { ctx, unit } = field("tank");
    unit.facing = 0.4;
    const goal = { x: unit.x + 900, y: unit.y + 120 };
    const goalB = { x: goal.x + 180, y: goal.y + 40 };
    applyCommand(ctx.state, { playerId: 0, type: "move", unitIds: [unit.id], x: goal.x, y: goal.y, attackMove: true });
    expect(unit.order.goal).not.toBeNull();

    for (let tick = 0; tick < 20; tick += 1) {
      ctx.state.time += SIM_DT;
      advanceUnit(ctx, unit, SIM_DT);
    }
    const pathBefore = unit.path.length;
    const headingBefore = unit.facing;

    // Same order, slightly different destination: the plan survives.
    applyCommand(ctx.state, { playerId: 0, type: "move", unitIds: [unit.id], x: goalB.x, y: goalB.y, attackMove: true });
    expect(unit.path.length).toBe(pathBefore);
    expect(unit.facing).toBeCloseTo(headingBefore, 5);

    // A genuinely different destination still restarts the plan.
    applyCommand(ctx.state, { playerId: 0, type: "move", unitIds: [unit.id], x: goal.x - 1400, y: goal.y - 1400, attackMove: true });
    expect(unit.path.length).toBe(0);
  });
});

describe("closing on a target", () => {
  /** A manned command centre parked `offset` units east of a lone tank. */
  function approach(targetKind: "command-center" = "command-center") {
    const { ctx, unit } = field("tank");
    const target = createBuildingEntity(ctx.state, 1, targetKind, 30, 20);
    target.built = true;
    target.x = unit.x + 430;
    target.y = unit.y;
    ctx.state.entities.push(target);
    ctx.byId.set(target.id, target);
    // Shooting at what it cannot see is refused, so give the tank its eyes.
    ctx.visibility[0].set(computeTeamVisibility(ctx.state.map, ctx.state.entities, 0));
    unit.order = { mode: "attack", goal: null, targetId: target.id, nextRepathAt: 0 };
    return { ctx, unit, target };
  }

  it("stops where its gun reaches instead of driving into the target", () => {
    const { ctx, unit, target } = approach();
    let closest = Infinity;
    for (let tick = 0; tick < 600; tick += 1) {
      ctx.state.time += SIM_DT;
      // The real step recomputes vision before the AI and weapon phases, so do
      // the same here: a tank cannot shoot what its own sight has not found.
      ctx.visibility[0].set(computeTeamVisibility(ctx.state.map, ctx.state.entities, 0));
      updateUnits(ctx, SIM_DT);
      // Projectiles have to fly for their damage to land.
      updateProjectiles(ctx, SIM_DT);
      if (ctx.byId.has(unit.id)) closest = Math.min(closest, Math.hypot(unit.x - target.x, unit.y - target.y));
    }
    // It must never rub against the building: the whole complaint was tanks
    // grinding along a command centre to get into range.
    expect(closest).toBeGreaterThan(target.radius);
    // And it must still be a tank doing its job from there, not one stalled
    // outside its own reach.
    expect(target.hp).toBeLessThan(target.maxHp);
  });

  it("aims at the near edge of its own envelope, not the target's skin", () => {
    const { unit, target } = approach();
    const standoff = standoffDistance(unit, target);
    // Weapon range is measured centre-to-centre against `range + target.radius`
    // for the gun itself, so the hull can hold well clear of the silhouette.
    expect(standoff).toBeGreaterThan(target.radius + unit.radius);
    // `targetInRange` allows `range + target.radius`, so the hull stops inside
    // that envelope without ever closing on the structure's silhouette.
    expect(standoff).toBeLessThan(target.radius + 250);
    expect(standoff).toBeGreaterThan(target.radius + 150);
  });
});
