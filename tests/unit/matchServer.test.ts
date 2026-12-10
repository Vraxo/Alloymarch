import { beforeEach, describe, expect, it } from "vitest";
import { MatchServer } from "../../server/multiplayer/matchServer";
import type { Client } from "../../server/core/types";
import type { ClientMessage, ServerMessage } from "../../src/multiplayer/protocol";
import { MAX_DISCONNECT_SECONDS } from "../../server/core/types";

/**
 * The authoritative match server, driven in-process.
 *
 * This is the layer with the worst coverage and the highest stakes: it decides
 * who gets into a match, whose commands are accepted, and what each player is
 * allowed to see. It is also the layer a browser cannot test honestly, because
 * the interesting behaviour is refusal — a client lying about its player id, or
 * a non-host rewriting the lobby — and the client's own code never exercises
 * those paths.
 *
 * `MatchServer` takes a `Client` interface, so these are real clients as far as
 * the server is concerned, with no socket, no port and no timing. `tick(now)`
 * takes its clock as an argument, so reconnection timeouts are tested by
 * advancing a number rather than waiting 75 seconds.
 */

const OPEN = 1;

interface FakeClient extends Client {
  /** Everything the server has sent this client, oldest first. */
  inbox: ServerMessage[];
}

function makeClient(server: MatchServer, id: string, name = id): FakeClient {
  const inbox: ServerMessage[] = [];
  const socket = {
    readyState: OPEN,
    send: (payload: string) => {
      inbox.push(JSON.parse(payload) as ServerMessage);
    }
  } as unknown as Client["socket"];
  const client: FakeClient = {
    id,
    socket,
    name,
    resumeToken: "",
    roomId: null,
    playerId: null,
    connectedAt: Date.now(),
    commandTimestamps: [],
    authenticated: false,
    inbox
  };
  server.registerClient(client, name);
  return client;
}

function send(client: FakeClient, message: ClientMessage): void {
  server().handleMessage(client, message);
}

let current: MatchServer;

function server(): MatchServer {
  return current;
}

/** The last message of a type, or undefined. */
function last<T extends ServerMessage["type"]>(client: FakeClient, type: T): Extract<ServerMessage, { type: T }> | undefined {
  for (let index = client.inbox.length - 1; index >= 0; index -= 1) {
    const message = client.inbox[index];
    if (message.type === type) return message as Extract<ServerMessage, { type: T }>;
  }
  return undefined;
}

function errors(client: FakeClient): string[] {
  return client.inbox.filter((message) => message.type === "error").map((message) => (message as { message: string }).message);
}

/** Put two clients into a running private match and return the room id. */
function startDuel(host: FakeClient, guest: FakeClient): string {
  send(host, { type: "create-room" });
  const code = last(host, "room")!.code;
  send(guest, { type: "join-room", code });
  send(host, { type: "start-match" });
  const start = last(host, "match-start")!;
  return start.info.matchId;
}

/**
 * A clock the tests advance by hand. `tick()` clamps catch-up to a quarter
 * second of wall clock, so two ticks at the same timestamp simulate nothing —
 * which makes "the unit did not move" pass for the wrong reason.
 */
let clock = 0;

function advance(ms: number): void {
  // Never move the clock backwards past the room's own `Date.now()` stamp:
  // `tick` computes `now - room.lastUpdate`, and a negative difference means no
  // step runs. This was a real flake — it passed on a fast machine and failed in
  // CI, where a few milliseconds of setup drift made `elapsed` slightly negative.
  clock = Math.max(clock, Date.now()) + ms;
  current.tick(clock);
}

/**
 * Advance across several snapshot intervals. A single tick that lands exactly on
 * the first interval boundary can miss the broadcast by a rounding error, so
 * anything that waits for a snapshot asks for more than one interval's worth.
 */
function advanceFor(ms: number, step = 100): void {
  for (let elapsed = 0; elapsed < ms; elapsed += step) advance(step);
}

beforeEach(() => {
  clock = Date.now();
  // Distinct bytes per call: with a constant fake every client shares one resume
  // token, and a resume then restores the wrong seat.
  let sequence = 0;
  current = new MatchServer({
    log: () => {},
    randomBytes: (size) => {
      sequence += 1;
      return Buffer.alloc(size, sequence);
    }
  });
  clock = Date.now();
  // Rooms are stamped with `Date.now()`, so the test clock starts there and only
  // moves when a test asks it to.
});

describe("match server: connection", () => {
  it("welcomes a client with a resume token", () => {
    const client = makeClient(current, "a", "Havoc");
    const welcome = client.inbox[0];
    expect(welcome.type).toBe("welcome");
    expect((welcome as { name: string }).name).toBe("Havoc");
    expect(client.resumeToken).toHaveLength(48);
    expect(current.clientCount).toBe(1);
  });

  it("sanitises a hostile display name", () => {
    // Names are shown to other players and stored on the room, so they are not
    // passed through verbatim.
    const client = makeClient(current, "a", "<script>alert(1)</script>");
    expect(client.name).not.toContain("<");
    expect(client.name).toBe("scriptalert1script");
  });

  it("answers a ping with the same nonce", () => {
    const client = makeClient(current, "a");
    send(client, { type: "ping", time: 1234 });
    const pong = last(client, "pong");
    expect(pong?.time).toBe(1234);
  });

  it("rejects an unknown message rather than ignoring it", () => {
    const client = makeClient(current, "a");
    current.handleMessage(client, { type: "nonsense" } as unknown as ClientMessage);
    expect(errors(client)).toContain("Unknown message.");
  });
});

describe("match server: matchmaking", () => {
  it("pairs two queued clients into one match", () => {
    const a = makeClient(current, "a", "Havoc");
    const b = makeClient(current, "b", "Vesper");
    send(a, { type: "find-match" });
    // One player waiting is not a match.
    expect(last(a, "match-start")).toBeUndefined();
    expect(last(a, "queue-status")?.size).toBe(1);
    send(b, { type: "find-match" });
    const startA = last(a, "match-start");
    const startB = last(b, "match-start");
    expect(startA?.info.matchId).toBe(startB?.info.matchId);
    expect(startA?.info.players).toHaveLength(2);
    expect(current.roomCount).toBe(1);
  });

  it("never pairs a 2v2 queue with a 1v1 queue", () => {
    // A solo player must not be dragged into someone else's four-player match,
    // and three players are not a 2v2.
    const a = makeClient(current, "a");
    const b = makeClient(current, "b");
    const c = makeClient(current, "c");
    send(a, { type: "find-match", size: 4 });
    send(b, { type: "find-match", size: 4 });
    send(c, { type: "find-match", size: 2 });
    expect(last(a, "match-start")).toBeUndefined();
    expect(last(c, "match-start")).toBeUndefined();
    expect(current.roomCount).toBe(0);
  });

  it("gives a paired 1v1 opposite teams", () => {
    const a = makeClient(current, "a");
    const b = makeClient(current, "b");
    send(a, { type: "find-match" });
    send(b, { type: "find-match" });
    const players = last(a, "match-start")!.info.players;
    expect(new Set(players.map((player) => player.team)).size).toBe(2);
    expect(new Set(players.map((player) => player.spawnSlot)).size).toBe(2);
  });

  it("removes a client from the queue when it cancels", () => {
    const a = makeClient(current, "a");
    const b = makeClient(current, "b");
    send(a, { type: "find-match" });
    send(a, { type: "cancel-queue" });
    send(b, { type: "find-match" });
    // b is alone now, so no match.
    expect(last(b, "match-start")).toBeUndefined();
    expect(last(a, "queue-status")?.position).toBe(0);
  });

  it("does not queue the same client twice", () => {
    const a = makeClient(current, "a");
    send(a, { type: "find-match" });
    send(a, { type: "find-match" });
    expect(last(a, "queue-status")?.size).toBe(1);
  });

  it("starts a practice match immediately against an AI", () => {
    const solo = makeClient(current, "a", "Solo");
    send(solo, { type: "find-match", practice: true, difficulty: "normal" });
    const start = last(solo, "match-start")!;
    expect(start.info.players.some((player) => player.isBot)).toBe(true);
    expect(start.info.snapshot.entities.length).toBeGreaterThan(0);
  });

  it("gives a hard practice match two AI opponents", () => {
    const solo = makeClient(current, "a", "Solo");
    send(solo, { type: "find-match", practice: true, difficulty: "hard" });
    const bots = last(solo, "match-start")!.info.players.filter((player) => player.isBot);
    expect(bots).toHaveLength(2);
  });

  it("rejects an unknown fog mode instead of defaulting silently", () => {
    const client = makeClient(current, "a");
    current.handleMessage(client, { type: "find-match", fogMode: "bogus" } as unknown as ClientMessage);
    expect(errors(client).join()).toContain("fog");
    expect(last(client, "match-start")).toBeUndefined();
  });

  it("rejects an unknown map rather than falling back", () => {
    const client = makeClient(current, "a");
    send(client, { type: "find-match", mapId: "not-a-map" });
    expect(errors(client).length).toBeGreaterThan(0);
    expect(last(client, "match-start")).toBeUndefined();
  });
});

describe("match server: private rooms", () => {
  it("issues a six-character code and stores the host options", () => {
    const host = makeClient(current, "host", "Hostile");
    send(host, { type: "create-room", fogMode: "basic" });
    const room = last(host, "room")!;
    expect(room.code).toHaveLength(6);
    expect(room.fogMode).toBe("basic");
    expect(room.players).toHaveLength(1);
  });

  it("puts a joining guest on the opposite team", () => {
    const host = makeClient(current, "host");
    const guest = makeClient(current, "guest");
    send(host, { type: "create-room" });
    send(guest, { type: "join-room", code: last(host, "room")!.code });
    const room = last(host, "room")!;
    expect(room.players).toHaveLength(2);
    expect(new Set(room.players.map((player) => player.team)).size).toBe(2);
  });

  it("rejects a bad invite code", () => {
    const guest = makeClient(current, "guest");
    send(guest, { type: "join-room", code: "ZZZZZZ" });
    expect(errors(guest).length).toBeGreaterThan(0);
  });

  it("refuses to let a guest rearrange the lobby", () => {
    const host = makeClient(current, "host");
    const guest = makeClient(current, "guest");
    send(host, { type: "create-room" });
    send(guest, { type: "join-room", code: last(host, "room")!.code });
    for (const message of [
      { type: "add-bot" },
      { type: "remove-bot", playerId: 0 },
      { type: "set-map", mapId: "ember-hollow" },
      { type: "set-seat", playerId: 0, spawnSlot: 2 },
      { type: "start-match" }
    ] as ClientMessage[]) {
      send(guest, message);
    }
    const refusals = errors(guest);
    expect(refusals.filter((message) => message.startsWith("Only the host"))).toHaveLength(5);
    expect(last(host, "match-start")).toBeUndefined();
  });

  it("lets the host change the map and carries it into the match", () => {
    const host = makeClient(current, "host");
    const guest = makeClient(current, "guest");
    send(host, { type: "create-room" });
    send(guest, { type: "join-room", code: last(host, "room")!.code });
    send(host, { type: "set-map", mapId: "ember-hollow" });
    expect(last(host, "room")?.mapId).toBe("ember-hollow");
    send(host, { type: "start-match" });
    expect(last(host, "match-start")!.info.mapId).toBe("ember-hollow");
  });

  it("swaps seats instead of rejecting a move onto an occupied pad", () => {
    const host = makeClient(current, "host");
    const guest = makeClient(current, "guest");
    send(host, { type: "create-room" });
    send(guest, { type: "join-room", code: last(host, "room")!.code });
    const before = last(host, "room")!.players;
    const hostSlot = before.find((player) => player.team === 0)!.spawnSlot;
    const guestSlot = before.find((player) => player.team === 1)!.spawnSlot;
    send(host, { type: "set-seat", playerId: 0, spawnSlot: guestSlot });
    const after = last(host, "room")!.players;
    expect(after.find((player) => player.playerId === 0)!.spawnSlot).toBe(guestSlot);
    // The displaced player took the vacated pad, so seats stay unique.
    expect(after.filter((player) => player.spawnSlot === hostSlot)).toHaveLength(1);
    expect(new Set(after.map((player) => player.spawnSlot)).size).toBe(2);
  });

  it("rejects a deployment pad that does not exist", () => {
    const host = makeClient(current, "host");
    send(host, { type: "create-room" });
    send(host, { type: "set-seat", playerId: 0, spawnSlot: 9 });
    expect(errors(host).join()).toContain("deployment slot");
  });

  it("will not start a match that is not legally seated", () => {
    const host = makeClient(current, "host");
    const guest = makeClient(current, "guest");
    send(host, { type: "create-room" });
    send(guest, { type: "join-room", code: last(host, "room")!.code });
    // Force both onto the same team, which is not a legal duel.
    send(host, { type: "set-seat", playerId: 1, team: 0 });
    send(host, { type: "start-match" });
    expect(last(host, "match-start")).toBeUndefined();
    expect(errors(host).length).toBeGreaterThan(0);
  });

  it("renumbers players after a bot is removed", () => {
    // Player ids are positional on the wire, so a gap would mismatch the client.
    const host = makeClient(current, "host");
    send(host, { type: "create-room" });
    send(host, { type: "add-bot", team: 1 });
    const withBot = last(host, "room")!;
    const botId = withBot.players.find((player) => player.isBot)!.playerId;
    send(host, { type: "remove-bot", playerId: botId });
    const after = last(host, "room")!.players;
    expect(after.some((player) => player.isBot)).toBe(false);
    expect(after.map((player) => player.playerId)).toEqual(after.map((_, index) => index));
  });

  it("refuses to overfill a room", () => {
    const host = makeClient(current, "host");
    send(host, { type: "create-room" });
    for (let index = 0; index < 4; index += 1) send(host, { type: "add-bot" });
    // One host plus four bots exceeds the four-seat limit.
    expect(errors(host).join()).toContain("full");
  });
});

describe("match server: matches", () => {
  it("starts both commanders on the same match with their own seat", () => {
    const host = makeClient(current, "host");
    const guest = makeClient(current, "guest");
    const matchId = startDuel(host, guest);
    const hostStart = last(host, "match-start")!;
    const guestStart = last(guest, "match-start")!;
    expect(guestStart.info.matchId).toBe(matchId);
    expect(hostStart.info.viewerPlayerId).not.toBe(guestStart.info.viewerPlayerId);
    expect(hostStart.info.spawnSlot).not.toBe(guestStart.info.spawnSlot);
  });

  it("advances the simulation and broadcasts snapshots", () => {
    const host = makeClient(current, "host");
    const guest = makeClient(current, "guest");
    startDuel(host, guest);
    const before = host.inbox.length;
    advanceFor(1000);
    expect(host.inbox.length).toBeGreaterThan(before);
    const snapshot = last(host, "snapshot");
    expect(snapshot?.snapshot.tick).toBeGreaterThan(0);
  });

  it("rewrites the player id on a command, never trusting the client", () => {
    // Fog would hide the host's units from the guest and make this unobservable,
    // so the duel is fought with fog off.
    const host = makeClient(current, "host");
    const guest = makeClient(current, "guest");
    send(host, { type: "create-room", fogMode: "none" });
    send(guest, { type: "join-room", code: last(host, "room")!.code });
    send(host, { type: "start-match" });

    const hostUnit = last(host, "match-start")!.info.snapshot.entities.find(
      (entity) => entity.category === "unit" && entity.ownerId === host.playerId
    );
    expect(hostUnit).toBeDefined();
    const goal = { x: hostUnit!.x + 40, y: hostUnit!.y + 40 };

    // The guest claims to be the host, and tries to move the host's own unit.
    send(guest, {
      type: "command",
      command: { playerId: host.playerId!, type: "move", unitIds: [hostUnit!.id], ...goal }
    });
    advanceFor(300);
    const afterSpoof = last(host, "snapshot")!.snapshot.entities.find((entity) => entity.id === hostUnit!.id)!;
    // The command was recorded against the guest, so the host's unit never got it.
    expect(afterSpoof.x).toBe(hostUnit!.x);
    expect(afterSpoof.y).toBe(hostUnit!.y);

    // The control: the same order from the unit's real owner does move it. Without
    // this, the assertions above would pass on a server that ignores all commands.
    send(host, {
      type: "command",
      command: { playerId: host.playerId!, type: "move", unitIds: [hostUnit!.id], ...goal }
    });
    advanceFor(300);
    const afterLegit = last(host, "snapshot")!.snapshot.entities.find((entity) => entity.id === hostUnit!.id)!;
    expect(afterLegit.x).not.toBe(hostUnit!.x);
  });

  it("drops commands outside a running match", () => {
    const host = makeClient(current, "host");
    send(host, { type: "create-room" });
    // Still in the lobby, so there is no match to command.
    send(host, { type: "command", command: { playerId: 0, type: "move", unitIds: [1], x: 1, y: 1 } });
    expect(last(host, "snapshot")).toBeUndefined();
  });

  it("rate-limits a command flood", () => {
    const host = makeClient(current, "host");
    const guest = makeClient(current, "guest");
    startDuel(host, guest);
    for (let index = 0; index < 70; index += 1) {
      send(guest, { type: "command", command: { playerId: 1, type: "move", unitIds: [1], x: 1, y: 1 } });
    }
    expect(errors(guest)).toContain("Too many commands.");
  });

  it("ends the match when a commander surrenders, and names the winner", () => {
    const host = makeClient(current, "host");
    const guest = makeClient(current, "guest");
    startDuel(host, guest);
    send(guest, { type: "surrender" });
    const end = last(host, "match-end");
    expect(end).toBeDefined();
    expect(end!.result.winnerTeam).toBe(0);
    expect(end!.result.players).toHaveLength(2);
  });

  it("does not send a surrender result to a bot seat", () => {
    const solo = makeClient(current, "solo");
    send(solo, { type: "find-match", practice: true });
    send(solo, { type: "surrender" });
    // One match-end for the human, none for the AI.
    expect(solo.inbox.filter((message) => message.type === "match-end")).toHaveLength(1);
  });
});

describe("match server: disconnection", () => {
  it("pauses a match and tells the opponent", () => {
    const host = makeClient(current, "host");
    const guest = makeClient(current, "guest");
    startDuel(host, guest);
    advanceFor(300);
    const tickBefore = last(host, "snapshot")!.snapshot.tick;
    current.handleDisconnect(guest);
    const left = last(host, "opponent-left");
    expect(left?.playerName).toBe("guest");
    // Paused: further ticks must not advance the simulation.
    advance(500);
    expect(last(host, "snapshot")!.snapshot.tick).toBe(tickBefore);
  });

  it("forfeits the match once the grace period expires", () => {
    const host = makeClient(current, "host");
    const guest = makeClient(current, "guest");
    startDuel(host, guest);
    current.handleDisconnect(guest);
    advance((MAX_DISCONNECT_SECONDS + 1) * 1000);
    const end = last(host, "match-end");
    expect(end).toBeDefined();
    expect(end!.result.winnerTeam).toBe(0);
  });

  it("restores the same seat on reconnect", () => {
    const host = makeClient(current, "host");
    const guest = makeClient(current, "guest");
    const matchId = startDuel(host, guest);
    const seat = last(guest, "match-start")!.info.viewerPlayerId;
    const token = guest.resumeToken;
    current.handleDisconnect(guest);
    const returning = makeClient(current, "returning", "Vanguard");
    send(returning, { type: "hello", name: "Vanguard", resumeToken: token });
    const resumed = last(returning, "match-start");
    expect(resumed?.info.matchId).toBe(matchId);
    expect(resumed?.info.viewerPlayerId).toBe(seat);
    expect(last(host, "opponent-back")).toBeDefined();
  });

  it("rejects a resume token that belongs to no match", () => {
    const stranger = makeClient(current, "stranger");
    send(stranger, { type: "resume", token: "not-a-real-token" });
    expect(errors(stranger).join()).toContain("no longer available");
  });

  it("removes a lobby player who disconnects instead of holding the seat", () => {
    const host = makeClient(current, "host");
    const guest = makeClient(current, "guest");
    send(host, { type: "create-room" });
    send(guest, { type: "join-room", code: last(host, "room")!.code });
    current.handleDisconnect(guest);
    expect(last(host, "room")!.players).toHaveLength(1);
  });
});
