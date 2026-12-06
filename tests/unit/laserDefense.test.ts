import { describe, expect, it } from "vitest";
import { createMatch } from "../../src/game/match";
import { createSimContext } from "../../src/game/context";
import { updateLaserDefenses } from "../../src/game/combat";
import { createBuildingEntity } from "../../src/game/structures";
import type { BuildingState, MatchState, Projectile } from "../../src/game/types";
import type { NavGrid } from "../../src/game/pathfinding";

function matchWithLaser(): { state: MatchState; laser: BuildingState; nav: NavGrid } {
  const match = createMatch({
    seed: 9090,
    mapId: "rusted-pass",
    players: [{ name: "Vanguard" }, { name: "Compact" }],
    startingCredits: 4000
  });
  const laser = createBuildingEntity(match.state, 0, "laser-defense", 40, 40);
  laser.built = true;
  laser.buildProgress = 1;
  laser.cooldown = 0;
  match.state.entities.push(laser);
  return { state: match.state, laser, nav: match.nav };
}

function shellAt(state: MatchState, x: number, y: number, interceptable = true, team: 0 | 1 = 1): Projectile {
  return {
    id: state.nextId++,
    team,
    ownerId: team,
    sourceId: -1,
    kind: "shell",
    x,
    y,
    z: 8,
    targetId: null,
    targetX: x,
    targetY: y,
    speed: 720,
    damage: 34,
    damageType: "cannon",
    splashRadius: 0,
    canHitAir: false,
    interceptable,
    sourceKind: "tank",
    originX: x,
    originY: y
  };
}

describe("laser defense interception", () => {
  it("shoots down an incoming interceptable shell inside its radius", () => {
    const { state, laser, nav } = matchWithLaser();
    state.projectiles.push(shellAt(state, laser.x + 100, laser.y));
    updateLaserDefenses(createSimContext(state, nav), 1 / 60);
    expect(state.projectiles).toHaveLength(0);
    expect(laser.kills).toBe(1);
    expect(state.effects.some((effect) => effect.kind === "intercept")).toBe(true);
  });

  it("ignores bullets that are not interceptable and friendly fire", () => {
    const { state, laser, nav } = matchWithLaser();
    state.projectiles.push(shellAt(state, laser.x + 100, laser.y, false));
    state.projectiles.push(shellAt(state, laser.x + 110, laser.y, true, 0));
    updateLaserDefenses(createSimContext(state, nav), 1 / 60);
    expect(state.projectiles).toHaveLength(2);
  });

  it("paces interceptions instead of deleting a whole volley at once", () => {
    const { state, laser, nav } = matchWithLaser();
    state.projectiles.push(shellAt(state, laser.x + 80, laser.y));
    state.projectiles.push(shellAt(state, laser.x + 120, laser.y));
    const ctx = createSimContext(state, nav);
    updateLaserDefenses(ctx, 1 / 60);
    expect(state.projectiles).toHaveLength(1);
    updateLaserDefenses(ctx, 1 / 60);
    expect(state.projectiles).toHaveLength(1);
    laser.cooldown = 0;
    updateLaserDefenses(ctx, 1 / 60);
    expect(state.projectiles).toHaveLength(0);
    expect(laser.kills).toBe(2);
  });

  it("reaches further once upgraded", () => {
    const { state, laser, nav } = matchWithLaser();
    laser.level = 2;
    state.projectiles.push(shellAt(state, laser.x + 450, laser.y));
    updateLaserDefenses(createSimContext(state, nav), 1 / 60);
    expect(state.projectiles).toHaveLength(0);
  });
});
