import { describe, expect, it } from "vitest";
import type { FogMode } from "../../src/game/fog";
import { createMatch, stepMatch } from "../../src/game/match";
import { createSnapshot } from "../../src/game/snapshot";
import { computeTeamVisibility, isWorldPointVisible, VISIBLE } from "../../src/game/visibility";
import { applySnapshot, createView } from "../../src/battle/viewState";

function game(fogMode?: FogMode) {
  return createMatch({
    seed: 8080,
    mapId: "rusted-pass",
    fogMode,
    players: [{ name: "Vanguard" }, { name: "Compact" }]
  });
}

describe("fog of war", () => {
  it("gives each team vision only around its own entities", () => {
    const match = game();
    const visibility = computeTeamVisibility(match.state.map, match.state.entities, 0);
    const own = match.state.entities.find((entity) => entity.team === 0)!;
    const enemy = match.state.entities.find((entity) => entity.team === 1)!;

    expect(isWorldPointVisible(visibility, match.state.map, own.x, own.y)).toBe(true);
    expect(isWorldPointVisible(visibility, match.state.map, enemy.x, enemy.y)).toBe(false);
  });

  it("filters enemy units, enemy credits and distant projectiles from a team snapshot", () => {
    const match = game();
    const snapshot = createSnapshot(match.state, 0);

    expect(snapshot.viewerTeam).toBe(0);
    expect(snapshot.entities.some((entity) => entity.team === 0)).toBe(true);
    expect(snapshot.entities.some((entity) => entity.team === 1)).toBe(false);
    expect(snapshot.players.find((player) => player.id === 1)!.credits).toBe(0);
    expect(snapshot.players.find((player) => player.id === 0)!.credits).toBeGreaterThan(0);
  });

  it("keeps both sides visible to spectators and allows fog-free headless simulation", () => {
    const match = game();
    const snapshot = createSnapshot(match.state, null);
    expect(snapshot.viewerTeam).toBeNull();
    expect(snapshot.entities.some((entity) => entity.team === 0)).toBe(true);
    expect(snapshot.entities.some((entity) => entity.team === 1)).toBe(true);
  });

  it("defaults every match to line-of-sight fog", () => {
    const match = game();
    expect(match.state.fogMode).toBe("los");
    expect(createSnapshot(match.state, 0).fogMode).toBe("los");
  });

  it("basic fog keeps explored ground and its enemy traffic visible", () => {
    const match = game("basic");
    const state = match.state;
    const own = state.entities.find((entity) => entity.team === 0 && entity.category === "unit")!;
    const enemy = state.entities.find((entity) => entity.team === 1)!;
    const origin = { x: own.x, y: own.y };

    // Scout the enemy position, then withdraw out of sight.
    own.x = enemy.x;
    own.y = enemy.y;
    stepMatch(match);
    own.x = origin.x;
    own.y = origin.y;
    stepMatch(match);

    const currentSight = computeTeamVisibility(state.map, state.entities, 0);
    expect(isWorldPointVisible(currentSight, state.map, enemy.x, enemy.y)).toBe(false);

    const snapshot = createSnapshot(state, 0);
    expect(snapshot.fogMode).toBe("basic");
    expect(snapshot.entities.some((entity) => entity.id === enemy.id)).toBe(true);
  });

  it("none fog sends the whole battlefield but still hides enemy economy", () => {
    const match = game("none");
    const snapshot = createSnapshot(match.state, 0);
    const enemyEntities = match.state.entities.filter((entity) => entity.team === 1);

    expect(snapshot.fogMode).toBe("none");
    expect(snapshot.entities.filter((entity) => entity.team === 1)).toHaveLength(enemyEntities.length);
    expect(snapshot.players.find((player) => player.id === 1)!.credits).toBe(0);
  });

  it("mirrors no-fog and basic fog in the client's render grids", () => {
    const noFogMatch = game("none");
    const noFogView = createView(noFogMatch.state.map, 0, 0);
    applySnapshot(noFogView, createSnapshot(noFogMatch.state, 0));
    expect(noFogView.fogMode).toBe("none");
    expect([...noFogView.visible].every((value) => value === VISIBLE)).toBe(true);
    expect([...noFogView.explored].every((value) => value === 1)).toBe(true);

    const basicMatch = game("basic");
    const basicView = createView(basicMatch.state.map, 0, 0);
    applySnapshot(basicView, createSnapshot(basicMatch.state, 0));
    expect(basicView.fogMode).toBe("basic");
    for (let index = 0; index < basicView.visible.length; index += 1) {
      expect(basicView.visible[index] === VISIBLE).toBe(basicView.explored[index] === 1);
    }
  });
});
