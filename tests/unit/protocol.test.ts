import { describe, expect, it } from "vitest";
import { parseClientMessage, type ClientMessage } from "../../src/multiplayer/protocol";
import { createMatch } from "../../src/game/match";
import { createSnapshot } from "../../src/game/snapshot";

describe("wire protocol", () => {
  it("parses lobby, command and ping messages", () => {
    const hello: ClientMessage = { type: "hello", name: "Vanguard" };
    expect(parseClientMessage(JSON.stringify(hello))).toEqual(hello);

    const command: ClientMessage = {
      type: "command",
      command: { playerId: 0, type: "move", unitIds: [3, 4], x: 512, y: 768 }
    };
    expect(parseClientMessage(JSON.stringify(command))).toEqual(command);

    expect(parseClientMessage(JSON.stringify({ type: "find-match", practice: true, difficulty: "hard" }))).toEqual({
      type: "find-match",
      practice: true,
      difficulty: "hard"
    });
    expect(parseClientMessage(JSON.stringify({ type: "ping", time: 1234 }))).toEqual({ type: "ping", time: 1234 });
  });

  it("rejects malformed payloads instead of throwing", () => {
    expect(parseClientMessage("")).toBeNull();
    expect(parseClientMessage("{")).toBeNull();
    expect(parseClientMessage("null")).toBeNull();
    expect(parseClientMessage("42")).toBeNull();
    expect(parseClientMessage(JSON.stringify({ nope: true }))).toBeNull();
    expect(parseClientMessage(JSON.stringify({ type: 7 }))).toBeNull();
  });

  it("carries a full match-start payload over JSON without losing simulation state", () => {
    const match = createMatch({
      seed: 5150,
      mapId: "dust-basin",
      players: [{ name: "Vanguard" }, { name: "Compact" }]
    });
    const start = {
      matchId: "match-1",
      seed: match.state.seed,
      mapId: "dust-basin",
      map: match.state.map,
      players: match.state.players.map((player) => ({
        id: player.id,
        name: player.name,
        team: player.team,
        isBot: player.isBot
      })),
      viewerPlayerId: 0,
      tick: match.state.tick,
      snapshot: createSnapshot(match.state, 0)
    };

    const decoded = JSON.parse(JSON.stringify({ type: "match-start", info: start })) as {
      type: string;
      info: typeof start;
    };

    expect(decoded.type).toBe("match-start");
    expect(decoded.info.map).toEqual(match.state.map);
    expect(decoded.info.players).toHaveLength(2);
    expect(decoded.info.snapshot.entities.length).toBeGreaterThan(0);
    expect(decoded.info.seed).toBe(5150);
  });
});
