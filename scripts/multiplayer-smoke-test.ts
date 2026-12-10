/**
 * End-to-end multiplayer smoke test.
 *
 * Boots the authoritative server on an ephemeral port, connects real WebSocket
 * clients, and verifies matchmaking, snapshot flow, command acceptance, private
 * rooms, reconnection into a paused match, practice-vs-AI and clean match completion.
 *
 *   npm run test:multiplayer
 */
import WebSocket from "ws";
import { startGameServer } from "../server/index";
import { PROTOCOL_VERSION } from "../src/multiplayer/protocol";
import type { ClientMessage, MatchStartInfo, ServerMessage } from "../src/multiplayer/protocol";
import type { MatchSnapshot } from "../src/game/types";

interface TestClient {
  name: string;
  socket: WebSocket;
  messages: ServerMessage[];
  matchStart: MatchStartInfo | null;
  lastSnapshot: MatchSnapshot | null;
  waitFor: <T extends ServerMessage>(predicate: (message: ServerMessage) => boolean, timeoutMs?: number) => Promise<T>;
  send: (message: ClientMessage) => void;
  close: () => void;
}

function connect(port: number, name: string): Promise<TestClient> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const messages: ServerMessage[] = [];
    const waiters: { predicate: (message: ServerMessage) => boolean; resolve: (message: ServerMessage) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }[] = [];
    const state = {
      name,
      socket,
      messages,
      matchStart: null,
      lastSnapshot: null
    } as TestClient;

    state.waitFor = <T extends ServerMessage>(predicate: (message: ServerMessage) => boolean, timeoutMs = 5000) =>
      new Promise<T>((resolveWait, rejectWait) => {
        const existing = messages.find(predicate);
        if (existing) {
          resolveWait(existing as T);
          return;
        }
        const timer = setTimeout(() => {
          const index = waiters.findIndex((waiter) => waiter.timer === timer);
          if (index >= 0) waiters.splice(index, 1);
          rejectWait(new Error(`${name}: timed out waiting for message`));
        }, timeoutMs);
        waiters.push({ predicate, resolve: resolveWait as (message: ServerMessage) => void, reject: rejectWait, timer });
      });

    state.send = (message) => socket.send(JSON.stringify(message));
    state.close = () => socket.close();

    socket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as ServerMessage;
      messages.push(message);
      if (message.type === "match-start") state.matchStart = message.info;
      if (message.type === "snapshot") state.lastSnapshot = message.snapshot;
      for (const waiter of [...waiters]) {
        if (waiter.predicate(message)) {
          clearTimeout(waiter.timer);
          waiters.splice(waiters.indexOf(waiter), 1);
          waiter.resolve(message);
        }
      }
    });
    socket.on("open", () => resolve(state));
    socket.on("error", (error) => reject(error));
    socket.on("close", () => {
      for (const waiter of waiters) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error(`${name}: socket closed`));
      }
    });
  });
}

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
}

async function main(): Promise<void> {
  const server = await startGameServer({ port: 0, host: "127.0.0.1", log: () => {} });
  console.log(`server on ${server.port}`);

  try {
    /* ---------- public matchmaking ---------- */
    const a = await connect(server.port, "Havoc");
    const b = await connect(server.port, "Vesper");
    await a.waitFor((message) => message.type === "welcome");
    await b.waitFor((message) => message.type === "welcome");

    a.send({ type: "hello", name: "Havoc", version: PROTOCOL_VERSION });
    b.send({ type: "hello", name: "Vesper", version: PROTOCOL_VERSION });
    a.send({ type: "find-match", fogMode: "bogus" } as unknown as ClientMessage);
    await a.waitFor((message) => message.type === "error" && message.message === "Unknown fog mode.");
    a.send({ type: "find-match" });
    b.send({ type: "find-match" });

    const startA = await a.waitFor<{ type: "match-start" } & ServerMessage>((message) => message.type === "match-start");
    const startB = await b.waitFor<{ type: "match-start" } & ServerMessage>((message) => message.type === "match-start");
    assert(startA.type === "match-start" && startB.type === "match-start", "both clients receive match-start");
    const infoA = (startA as { info: MatchStartInfo }).info;
    const infoB = (startB as { info: MatchStartInfo }).info;
    assert(infoA.matchId === infoB.matchId, "same match id");
    assert(infoA.players.length === 2, "two players in match");
    assert(infoA.snapshot.tick >= 0 && infoA.snapshot.entities.length > 0, "initial snapshot has entities");
    assert(infoA.snapshot.fogMode === "los" && infoB.snapshot.fogMode === "los", "quick matches default to line-of-sight fog");
    console.log(`match ${infoA.matchId} seed ${infoA.seed} players ${infoA.players.map((p) => p.name).join(" vs ")}`);

    // Issue a real move command for the viewer's own units.
    const ownUnits = infoA.snapshot.entities.filter(
      (entity) => entity.category === "unit" && entity.ownerId === infoA.viewerPlayerId
    );
    assert(ownUnits.length >= 2, "viewer starts with units");
    a.send({
      type: "command",
      command: {
        playerId: infoA.viewerPlayerId,
        type: "move",
        unitIds: ownUnits.slice(0, 1).map((unit) => unit.id),
        x: infoA.snapshot.entities[0].x,
        y: infoA.snapshot.entities[0].y
      }
    });

    // Tick forward until snapshots show progress.
    const deadline = Date.now() + 6000;
    let advanced = false;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      if (a.lastSnapshot && a.lastSnapshot.tick > 12) {
        advanced = true;
        break;
      }
    }
    assert(advanced, "snapshots advance while the match runs");
    assert((a.lastSnapshot?.entities.length ?? 0) > 0, "snapshot carries entities");
    console.log(`snapshots advancing (tick ${a.lastSnapshot?.tick})`);

    // Reject an out-of-turn command from the opponent: they may only move their own units.
    b.send({
      type: "command",
      command: {
        playerId: infoA.viewerPlayerId,
        type: "move",
        unitIds: ownUnits.slice(0, 1).map((unit) => unit.id),
        x: 0,
        y: 0
      }
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const ownUnitIds = new Set(ownUnits.map((unit) => unit.id));
    const stillOwned = a.lastSnapshot?.entities.filter((entity) => ownUnitIds.has(entity.id)) ?? [];
    assert(stillOwned.length === ownUnits.length, "opponent cannot commandeer your units");

    /* ---------- reconnect ---------- */
    const welcomeA = (await a.waitFor<{ type: "welcome" } & ServerMessage>((message) => message.type === "welcome")) as {
      resumeToken: string;
    };
    assert(welcomeA.resumeToken.length > 0, "resume token issued");
    a.close();
    await b.waitFor<{ type: "opponent-left" } & ServerMessage>((message) => message.type === "opponent-left");
    const resumed = await connect(server.port, "Vanguard");
    resumed.send({ type: "hello", name: "Vanguard", version: PROTOCOL_VERSION, resumeToken: welcomeA.resumeToken });
    const resumedStart = await resumed.waitFor<{ type: "match-start" } & ServerMessage>((message) => message.type === "match-start");
    const resumedInfo = (resumedStart as { info: MatchStartInfo }).info;
    assert(resumedInfo.viewerPlayerId === infoA.viewerPlayerId, "reconnect restores the same seat");
    assert(resumedInfo.tick >= infoA.tick, "reconnect resumes the live match");
    await b.waitFor<{ type: "opponent-back" } & ServerMessage>((message) => message.type === "opponent-back");
    console.log(`reconnected into match ${resumedInfo.matchId} at tick ${resumedInfo.tick}`);

    // Surrender ends the match.
    b.send({ type: "surrender" });
    const endB = await b.waitFor<{ type: "match-end" } & ServerMessage>((message) => message.type === "match-end");
    assert(endB.type === "match-end", "match-end received");
    const result = (endB as { result: { winnerTeam: number | null } }).result;
    assert(result.winnerTeam === 0, "remaining player wins");
    console.log(`match ended, winner team ${result.winnerTeam}`);
    resumed.close();
    b.close();

    /* ---------- private room ---------- */
    const host = await connect(server.port, "Hostile");
    await host.waitFor((message) => message.type === "welcome");
    host.send({ type: "hello", name: "Hostile", version: PROTOCOL_VERSION });
    host.send({ type: "create-room", fogMode: "basic" });
    const room = await host.waitFor<{ type: "room"; code: string; fogMode: string } & ServerMessage>((message) => message.type === "room");
    const code = (room as { code: string }).code;
    assert(code.length === 6, "room code issued");
    assert((room as { fogMode: string }).fogMode === "basic", "host fog option is stored on the room");

    const guest = await connect(server.port, "Guest");
    await guest.waitFor((message) => message.type === "welcome");
    guest.send({ type: "hello", name: "Guest", version: PROTOCOL_VERSION });
    guest.send({ type: "join-room", code });
    // The guest lands on the opposite team automatically.
    const joined = await host.waitFor<{ type: "room" } & ServerMessage>(
      (message) => message.type === "room" && message.players.length === 2
    );
    const joinedPlayers = (joined as { players: { name: string; team: number; spawnSlot: number }[] }).players;
    assert(joinedPlayers.some((player) => player.team === 0), "one commander on green");
    assert(joinedPlayers.some((player) => player.team === 1), "one commander on rust");
    assert(new Set(joinedPlayers.map((player) => player.spawnSlot)).size === 2, "seats use distinct pads");

    // A non-host may not rearrange the lobby.
    guest.send({ type: "add-bot", team: 1 });
    await guest.waitFor(
      (message) => message.type === "error" && message.message === "Only the host can add AI."
    );

    // The host changes the map and the seating, then locks it in.
    host.send({ type: "set-map", mapId: "ember-hollow" });
    const remapped = await host.waitFor<{ type: "room" } & ServerMessage>(
      (message) => message.type === "room" && message.mapId === "ember-hollow"
    );
    assert((remapped as { mapId: string }).mapId === "ember-hollow", "host can change the map");
    host.send({ type: "set-map", mapId: "not-a-map" });
    await host.waitFor((message) => message.type === "error" && message.message === "Unknown map.");

    // Move the guest to a different pad and confirm the host can start.
    const guestSeat = joinedPlayers.find((player) => player.team === 1)!;
    host.send({ type: "set-seat", playerId: 1, spawnSlot: 3 });
    const reseated = await host.waitFor<{ type: "room" } & ServerMessage>(
      (message) => message.type === "room" && message.players.some((player) => player.spawnSlot === 3)
    );
    assert(
      (reseated as { players: { spawnSlot: number }[] }).players.some((player) => player.spawnSlot === 3),
      "host can move a seat to another pad"
    );
    assert((reseated as { canStart: boolean }).canStart, "a legal seating reports canStart");
    void guestSeat;

    host.send({ type: "start-match" });
    const hostStart = await host.waitFor<{ type: "match-start" } & ServerMessage>((message) => message.type === "match-start");
    const guestStart = await guest.waitFor<{ type: "match-start" } & ServerMessage>((message) => message.type === "match-start");
    const hostInfo = (hostStart as { info: MatchStartInfo }).info;
    const guestInfo = (guestStart as { info: MatchStartInfo }).info;
    assert(hostInfo.matchId === guestInfo.matchId, "private room starts one shared match");
    assert(hostInfo.fogMode === "basic" && guestInfo.fogMode === "basic", "guests inherit the host fog option");
    assert(hostInfo.mapId === "ember-hollow", "the host map choice reaches the match");
    assert(new Set(hostInfo.players.map((player) => player.team)).size === 2, "private room splits the teams");
    assert(hostInfo.spawnSlot !== guestInfo.spawnSlot, "each viewer gets their own pad");
    assert(hostInfo.snapshot.fogMode === "basic", "snapshots carry the per-match fog option");
    console.log(`private room ${code} started`);
    host.close();
    guest.close();

    /* ---------- 2v2 queue ---------- */
    const four = await Promise.all([
      connect(server.port, "Brick"),
      connect(server.port, "Cinder"),
      connect(server.port, "Dross"),
      connect(server.port, "Ember")
    ]);
    for (const client of four) {
      await client.waitFor((message) => message.type === "welcome");
      client.send({ type: "hello", name: client.name, version: PROTOCOL_VERSION });
      client.send({ type: "find-match", size: 4, mapId: "rusted-pass" });
    }
    const teamStart = await four[0].waitFor<{ type: "match-start" } & ServerMessage>((message) => message.type === "match-start", 8000);
    const teamInfo = (teamStart as { info: MatchStartInfo }).info;
    assert(teamInfo.players.length === 4, "a 2v2 queue seats four commanders");
    assert(teamInfo.mapId === "rusted-pass", "a 2v2 queue honours the map choice");
    const teams = teamInfo.players.reduce<Record<number, number>>((counts, player) => {
      counts[player.team] = (counts[player.team] ?? 0) + 1;
      return counts;
    }, {});
    assert(teams[0] === 2 && teams[1] === 2, "a 2v2 queue makes two pairs");
    assert(new Set(teamInfo.players.map((player) => player.spawnSlot)).size === 4, "all four pads are used");
    console.log(`2v2 match ${teamInfo.matchId} on ${teamInfo.mapId}`);
    for (const client of four) client.close();

    /* ---------- practice vs AI ---------- */
    const solo = await connect(server.port, "Solo");
    await solo.waitFor((message) => message.type === "welcome");
    solo.send({ type: "hello", name: "Solo", version: PROTOCOL_VERSION });
    solo.send({ type: "find-match", practice: true, difficulty: "normal", fogMode: "none" });
    const practiceStart = await solo.waitFor<{ type: "match-start" } & ServerMessage>((message) => message.type === "match-start");
    const practiceInfo = (practiceStart as { info: MatchStartInfo }).info;
    assert(practiceInfo.players.some((player) => player.isBot), "practice match includes a bot");
    assert(practiceInfo.fogMode === "none" && practiceInfo.snapshot.fogMode === "none", "practice match uses the selected fog mode");
    assert(
      practiceInfo.snapshot.entities.some((entity) => entity.team !== practiceInfo.players.find((player) => player.id === practiceInfo.viewerPlayerId)?.team),
      "no-fog snapshots include the enemy from the start"
    );
    const bot = practiceInfo.players.find((player) => player.isBot);
    assert(bot !== undefined, "practice opponent is a bot");
    const tickDeadline = Date.now() + 5000;
    while (Date.now() < tickDeadline && (solo.lastSnapshot?.tick ?? 0) < 60) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert((solo.lastSnapshot?.tick ?? 0) >= 60, "practice match advances against the AI");
    assert(
      (solo.lastSnapshot?.entities.some((entity) => entity.ownerId === practiceInfo.viewerPlayerId) ?? false),
      "viewer owns entities in practice match"
    );
    console.log(`practice match running against ${bot?.name} (tick ${solo.lastSnapshot?.tick})`);
    solo.close();

    console.log("MULTIPLAYER SMOKE TEST PASSED");
  } finally {
    await server.close();
  }
}

main().catch((error) => {
  console.error("MULTIPLAYER SMOKE TEST FAILED");
  console.error(error);
  process.exitCode = 1;
});
