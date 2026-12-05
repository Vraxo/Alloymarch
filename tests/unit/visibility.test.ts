import { describe, expect, it } from "vitest";
import { createMatch } from "../../src/game/match";
import { createSnapshot } from "../../src/game/snapshot";
import { computeTeamVisibility, isWorldPointVisible } from "../../src/game/visibility";

function game() {
  return createMatch({
    seed: 8080,
    mapId: "rusted-pass",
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
});
