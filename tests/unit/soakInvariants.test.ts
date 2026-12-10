import { describe, expect, it } from "vitest";
import { createBot } from "../../src/game/ai";
import { MAX_ENTITIES_PER_PLAYER, SIM_DT } from "../../src/game/constants";
import { createMatch } from "../../src/game/match";
import type { TeamId } from "../../src/game/types";
import { advanceRoom } from "../../server/multiplayer/roomTick";
import type { Room } from "../../server/core/types";

/**
 * The short, always-on half of the soak.
 *
 * `scripts/soak-test.ts` runs fifteen simulated minutes and is the real soak;
 * it is too slow to sit in `npm test`. This is the same loop held to the same
 * bounds for two minutes, which is long enough for a wave of bots to build,
 * fight, take casualties and leave wrecks behind — and short enough that a
 * regression here is found on every run rather than in a dispatched workflow.
 */

const SEATS: { name: string; team: TeamId; slot: number }[] = [
  { name: "Vanguard", team: 0, slot: 0 },
  { name: "Cinder", team: 0, slot: 2 },
  { name: "Marshal AI", team: 1, slot: 1 },
  { name: "Dross AI", team: 1, slot: 3 }
];

function newSoakRoom(seed: number): Room {
  return {
    id: "soak",
    code: "SOAK",
    practice: false,
    fogMode: "basic",
    mapId: "dust-basin",
    players: SEATS.map((seat, playerId) => ({
      playerId,
      name: seat.name,
      team: seat.team,
      spawnSlot: seat.slot,
      isBot: true,
      difficulty: "normal" as const,
      resumeToken: null,
      clientId: null,
      disconnectedAt: null
    })),
    match: createMatch({
      seed,
      mapId: "dust-basin",
      fogMode: "basic",
      players: SEATS.map((seat) => ({ name: seat.name, team: seat.team, spawnSlot: seat.slot, isBot: true }))
    }),
    status: "playing",
    createdAt: 0,
    lastUpdate: 0,
    accumulator: 0,
    snapshotAccumulator: 0,
    pendingEvents: [],
    bots: SEATS.map((_, playerId) => createBot(playerId, "normal")),
    finishedAt: null,
    startedAt: 0
  };
}

describe("two simulated minutes of a 2v2", () => {
  it("keeps every commander on the map and every number finite", () => {
    const room = newSoakRoom(0x50a4);
    const state = room.match!.state;
    const cap = MAX_ENTITIES_PER_PLAYER * SEATS.length + 64;
    const ticks = Math.round(120 / SIM_DT);

    for (let tick = 0; tick < ticks && state.phase === "playing"; tick += 1) {
      advanceRoom(room, SIM_DT);
      if (tick % 30 !== 0) continue;
      expect(state.entities.length).toBeLessThanOrEqual(cap);
      for (const entity of state.entities) {
        expect(Number.isFinite(entity.x) && Number.isFinite(entity.y)).toBe(true);
        expect(Number.isFinite(entity.hp)).toBe(true);
      }
    }

    const built = state.players.reduce((sum, player) => sum + player.stats.unitsBuilt + player.stats.buildingsBuilt, 0);
    const kills = state.players.reduce((sum, player) => sum + player.stats.kills, 0);
    // Held to having actually done something: four idle bases would satisfy
    // every bound above by never moving.
    expect(built).toBeGreaterThan(0);
    expect(kills).toBeGreaterThan(0);
    expect(state.tick).toBeGreaterThan(ticks / 2);
  });
});
