// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { startGameServer, type GameServer } from "../../server/index";
import { OnlineClient } from "../../src/multiplayer/onlineClient";
import type { MatchStartInfo } from "../../src/multiplayer/protocol";
import type { MatchSnapshot } from "../../src/game/types";

function waitFor<T>(check: () => T | null | undefined, timeoutMs = 8000): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = window.setInterval(() => {
      const value = check();
      if (value !== null && value !== undefined) {
        window.clearInterval(timer);
        resolve(value);
      } else if (Date.now() - started > timeoutMs) {
        window.clearInterval(timer);
        reject(new Error("timed out"));
      }
    }, 50);
  });
}

describe("browser online client", () => {
  it(
    "connects, finds a practice match, receives snapshots and sends commands",
    async () => {
      let server: GameServer | null = null;
      let client: OnlineClient | null = null;
      try {
        server = await startGameServer({ port: 0, host: "127.0.0.1", log: () => undefined });
        client = new OnlineClient(`ws://127.0.0.1:${server.port}/ws`);

        let start: MatchStartInfo | null = null;
        let latest: MatchSnapshot | null = null;
        let errorMessage: string | null = null;
        client.subscribe({
          welcome: () => client?.findMatch({ practice: true, difficulty: "easy" }),
          matchStart: (info) => {
            start = info;
          },
          snapshot: (snapshot) => {
            latest = snapshot;
          },
          error: (message) => {
            errorMessage = message;
          }
        });

        await client.connect("BrowserProbe");
        expect(client.connectionState).toBe("online");

        const info = await waitFor(() => start);
        expect(info.matchId).toMatch(/^m\d+$/);
        expect(info.viewerPlayerId).toBe(0);
        expect(info.snapshot.entities.length).toBeGreaterThan(0);
        expect(info.players.some((player) => player.isBot)).toBe(true);

        const firstTick = info.tick;
        const next = await waitFor(() => (latest && latest.tick > firstTick + 4 ? latest : null));
        expect(next.entities.length).toBeGreaterThan(0);
        expect(errorMessage).toBeNull();

        const ownUnit = next.entities.find((entity) => entity.ownerId === info.viewerPlayerId && entity.category === "unit");
        expect(ownUnit).toBeDefined();
        client.sendCommand({
          playerId: 1,
          type: "move",
          unitIds: [ownUnit!.id],
          x: 900,
          y: 900
        });

        await waitFor(() => (latest && latest.tick > next.tick + 8 ? latest : null));
        expect(errorMessage).toBeNull();
        expect(client.pingMs).toBeGreaterThanOrEqual(0);
      } finally {
        client?.close();
        await server?.close();
      }
    },
    20000
  );
});
