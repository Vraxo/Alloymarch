import { describe, expect, it } from "vitest";
import { createMatch } from "../../src/game/match";
import { createSimContext } from "../../src/game/context";
import { createNavGrid } from "../../src/game/pathfinding";
import { damageEntity } from "../../src/game/combat";
import { spawnUnit } from "../../src/game/structures";
import { EFFECT_TTL } from "../../src/game/constants";
import type { UnitState } from "../../src/game/types";

describe("battlefield corpses", () => {
  it("leaves a burnt wreck where a vehicle died", () => {
    const match = createMatch({ seed: 5, players: [{ name: "a", team: 0 }, { name: "b", team: 1 }] });
    const ctx = createSimContext(match.state, createNavGrid(match.state.map));
    const spawn = match.state.map.spawns[0];
    const victim = spawnUnit(ctx, 0, "tank", spawn.x + 300, spawn.y + 300) as UnitState;
    victim.facing = 1.2;
    const wreck = ctx.state.effects.find((effect) => effect.kind === "wreck");
    expect(wreck).toBeUndefined();

    damageEntity(ctx, victim, 99999, "cannon", null, 1);

    const corpses = ctx.state.effects.filter((effect) => effect.kind === "wreck");
    expect(corpses).toHaveLength(1);
    const corpse = corpses[0];
    expect(corpse.x).toBeCloseTo(victim.x, 5);
    expect(corpse.y).toBeCloseTo(victim.y, 5);
    // A wreck remembers which vehicle it was, so the hull matches the corpse.
    expect(corpse.modelKind).toBe("tank");
    expect(corpse.facing).toBeCloseTo(1.2, 5);
    // It lingers long enough to be seen, and is not permanent clutter.
    expect(corpse.ttl).toBe(EFFECT_TTL.wreck);
    expect(corpse.ttl).toBeGreaterThan(5);
    expect(corpse.ttl).toBeLessThan(20);
  });

  it("does not leave a wreck for destroyed structures", () => {
    const match = createMatch({ seed: 6, players: [{ name: "a", team: 0 }, { name: "b", team: 1 }] });
    const ctx = createSimContext(match.state, createNavGrid(match.state.map));
    const building = ctx.state.entities.find(
      (entity) => entity.category === "building" && entity.ownerId === 1
    )!;
    damageEntity(ctx, building, 99999, "cannon", null, 0);
    expect(ctx.state.effects.some((effect) => effect.kind === "wreck")).toBe(false);
    // Structures still produce their explosion.
    expect(ctx.state.effects.some((effect) => effect.kind === "explosion")).toBe(true);
  });
});
