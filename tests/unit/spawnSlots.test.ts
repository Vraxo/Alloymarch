import { describe, expect, it } from "vitest";
import { createMatch } from "../../src/game/match";
import { createMap, SPAWN_SLOTS } from "../../src/game/map";

function commandCenters(match: ReturnType<typeof createMatch>) {
  return match.state.entities.filter((entity) => entity.kind === "command-center");
}

describe("deployment slots", () => {
  it("generates four reachable pads on every preset", () => {
    for (const mapId of ["dust-basin", "rusted-pass", "ember-hollow", "ashwater-delta"]) {
      const map = createMap(4242, mapId);
      expect(map.spawns.length).toBe(SPAWN_SLOTS);
      for (const spawn of map.spawns) {
        expect(spawn.x).toBeGreaterThan(0);
        expect(spawn.y).toBeGreaterThan(0);
      }
      // Pads must be distinct so four commanders never stack.
      const keys = new Set(map.spawns.map((spawn) => `${spawn.x},${spawn.y}`));
      expect(keys.size).toBe(SPAWN_SLOTS);
    }
  });

  it("places a 2v2 command centre on the pad each player chose", () => {
    const match = createMatch({
      seed: 99,
      mapId: "dust-basin",
      players: [
        { name: "Alpha", team: 0, spawnSlot: 0 },
        { name: "Beta", team: 0, spawnSlot: 2 },
        { name: "Gamma", team: 1, spawnSlot: 1, isBot: true, difficulty: "normal" },
        { name: "Delta", team: 1, spawnSlot: 3, isBot: true, difficulty: "easy" }
      ]
    });

    const map = match.state.map;
    const bases = commandCenters(match);
    expect(bases).toHaveLength(4);
    for (const [index, player] of match.state.players.entries()) {
      expect(player.spawnSlot).toBe([0, 2, 1, 3][index]);
      const base = bases.find((entity) => entity.ownerId === player.id);
      expect(base).toBeDefined();
      const pad = map.spawns[player.spawnSlot!];
      // Bases are placed a short distance from the pad anchor, never on top of
      // another pad.
      expect(Math.hypot(base!.x - pad.x, base!.y - pad.y)).toBeLessThan(700);
    }
    // All four bases are in distinct corners.
    const corners = new Set(bases.map((base) => `${Math.round(base.x / 500)},${Math.round(base.y / 500)}`));
    expect(corners.size).toBe(4);
  });

  it("supports fewer players than pads", () => {
    const match = createMatch({
      seed: 7,
      mapId: "dust-basin",
      players: [
        { name: "Solo", team: 0, spawnSlot: 0 },
        { name: "Pair A", team: 1, spawnSlot: 1, isBot: true },
        { name: "Pair B", team: 1, spawnSlot: 3, isBot: true }
      ]
    });
    expect(match.state.players).toHaveLength(3);
    expect(commandCenters(match)).toHaveLength(3);
    // The unused pad 2 stays empty.
    const usedSlots = new Set(match.state.players.map((player) => player.spawnSlot));
    expect(usedSlots).toEqual(new Set([0, 1, 3]));
  });

  it("falls back to the team pad when no slot is given", () => {
    const match = createMatch({
      seed: 12,
      mapId: "dust-basin",
      players: [{ name: "One" }, { name: "Two", isBot: true }]
    });
    const bases = commandCenters(match);
    expect(bases).toHaveLength(2);
    expect(match.state.players[0].spawnSlot).toBeNull();
    expect(Math.hypot(bases[0].x - match.state.map.spawns[0].x, bases[0].y - match.state.map.spawns[0].y)).toBeLessThan(700);
    expect(Math.hypot(bases[1].x - match.state.map.spawns[1].x, bases[1].y - match.state.map.spawns[1].y)).toBeLessThan(700);
  });
});
