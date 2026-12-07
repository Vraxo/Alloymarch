import { describe, expect, it } from "vitest";
import { createMatch } from "../../src/game/match";
import { createSimContext } from "../../src/game/context";
import { createNavGrid, findPath, rebuildNavGrid } from "../../src/game/pathfinding";
import { advanceUnit, requestPath, setUnitGoal } from "../../src/game/movement";
import { spawnUnit } from "../../src/game/structures";
import { SIM_DT } from "../../src/game/constants";
import { TERRAIN_GROUND, TERRAIN_ROCK, type MatchState, type UnitState } from "../../src/game/types";

function flatState(): MatchState {
  const match = createMatch({ seed: 11, players: [{ name: "a", team: 0 }, { name: "b", team: 1 }] });
  const state = match.state;
  state.map.terrain.fill(TERRAIN_GROUND);
  state.entities = state.entities.filter((entity) => entity.category === "unit" || entity.kind === "command-center");
  return state;
}

describe("obstacle handling", () => {
  it("routes around a rock wall instead of pressing into it", () => {
    const state = flatState();
    // A wall across the whole map with exactly one gap near the top.
    for (let y = 1; y < state.map.height - 1; y += 1) {
      if (y === 6) continue;
      state.map.terrain[y * state.map.width + 28] = TERRAIN_ROCK;
    }
    const nav = createNavGrid(state.map);
    rebuildNavGrid(nav, state.entities);
    const from = { x: 20 * state.map.tileSize, y: 24 * state.map.tileSize };
    const to = { x: 36 * state.map.tileSize, y: 24 * state.map.tileSize };
    const path = findPath(nav, from, to);
    expect(path).not.toBeNull();
    // No sample along the route may sit inside rock, and the route has to pass
    // the gap on the wall column.
    let crossedAtGap = false;
    const tile = state.map.tileSize;
    for (let index = 1; index < path!.length; index += 1) {
      const a = path![index - 1];
      const b = path![index];
      const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (tile / 2));
      for (let step = 0; step <= steps; step += 1) {
        const t = steps === 0 ? 0 : step / steps;
        const tx = Math.floor((a.x + (b.x - a.x) * t) / tile);
        const ty = Math.floor((a.y + (b.y - a.y) * t) / tile);
        expect(state.map.terrain[ty * state.map.width + tx]).toBe(TERRAIN_GROUND);
        if (tx === 28 && ty === 6) crossedAtGap = true;
      }
    }
    expect(crossedAtGap).toBe(true);
  });

  it("prefers open lanes over squeezing along obstacle edges", () => {
    const state = flatState();
    const nav = createNavGrid(state.map);
    // A wall with two openings: a narrow scrape right against a rock, and a
    // wide lane a few tiles away.
    for (let x = 10; x < 44; x += 1) {
      state.map.terrain[20 * state.map.width + x] = TERRAIN_ROCK;
    }
    state.map.terrain[20 * state.map.width + 12] = TERRAIN_GROUND;
    state.map.terrain[20 * state.map.width + 30] = TERRAIN_GROUND;
    rebuildNavGrid(nav, state.entities);
    const path = findPath(
      nav,
      { x: 20 * state.map.tileSize, y: 14 * state.map.tileSize },
      { x: 20 * state.map.tileSize, y: 28 * state.map.tileSize }
    );
    expect(path).not.toBeNull();
    // The route's crossing tile is a gap, never a blocked pillar.
    for (const point of path!) {
      const tx = Math.floor(point.x / state.map.tileSize);
      const ty = Math.floor(point.y / state.map.tileSize);
      if (ty === 20) expect([12, 30]).toContain(tx);
    }
  });

  it("retries a failed route quickly instead of idling", () => {
    const state = flatState();
    const ctx = createSimContext(state, createNavGrid(state.map));
    const unit = spawnUnit(ctx, 0, "tank", 20 * state.map.tileSize, 20 * state.map.tileSize) as UnitState;
    // Wall the unit in completely.
    for (let dy = -2; dy <= 2; dy += 1) {
      for (let dx = -2; dx <= 2; dx += 1) {
        if (Math.abs(dx) < 2 && Math.abs(dy) < 2) continue;
        state.map.terrain[(20 + dy) * state.map.width + (20 + dx)] = TERRAIN_ROCK;
      }
    }
    rebuildNavGrid(ctx.nav, state.entities);
    const goal = { x: 40 * state.map.tileSize, y: 20 * state.map.tileSize };
    setUnitGoal(unit, goal, "move");
    advanceUnit(ctx, unit, SIM_DT);
    // A blocked unit schedules its next attempt well under a second later.
    expect(unit.order.nextRepathAt - ctx.state.time).toBeLessThanOrEqual(0.4);
    requestPath(ctx, unit, goal);
  });
});
