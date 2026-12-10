import { describe, expect, it } from "vitest";
import { MatchServer } from "../../server/multiplayer/matchServer";
import type { Client } from "../../server/core/types";
import { PROTOCOL_VERSION, parseClientMessage } from "../../src/multiplayer/protocol";
import type { ClientMessage, ServerMessage } from "../../src/multiplayer/protocol";
import { MAX_ROOM_PLAYERS } from "../../src/multiplayer/protocol";

/**
 * The wire boundary, attacked.
 *
 * `protocol.test.ts` checks that the three messages the client actually sends
 * round-trip. This file assumes the sender is not the client: a modified
 * browser, a stale tab, a script. Everything arriving on a socket is untrusted
 * JSON, and the server's job is to stay standing and stay honest about the
 * match — `validateCommand` is the defence, and a defence never exercised is a
 * defence nobody knows the state of.
 *
 * The generator is seeded, so a failure here is reproducible from the seed in
 * the assertion message rather than "it went red once in CI".
 */

/* ------------------------------------------------------------------ */
/* Deterministic junk                                                  */
/* ------------------------------------------------------------------ */

/** mulberry32 — small, seeded, and good enough to shuffle hostile shapes. */
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NASTY_NUMBERS = [
  0, -0, 1, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY,
  1e308, -1e308, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, 2 ** 31, -(2 ** 31),
  1.0000000001, 5e-324
];

const NASTY_STRINGS = [
  "", " ", "\u0000", "\u{1F4A5}", "a".repeat(4096), "%2e%2e%2f", "__proto__", "constructor",
  "<script>", "null", "undefined", "NaN", "\u202e"
];

const MESSAGE_TYPES = [
  "hello", "find-match", "cancel-queue", "create-room", "join-room", "leave-room",
  "set-seat", "add-bot", "remove-bot", "set-map", "start-match", "command", "resume",
  "surrender", "ping"
];

function junk(random: () => number, depth = 0): unknown {
  const roll = random();
  if (depth > 3 || roll < 0.25) {
    const leaf = random();
    if (leaf < 0.35) return NASTY_NUMBERS[Math.floor(random() * NASTY_NUMBERS.length)];
    if (leaf < 0.55) return NASTY_STRINGS[Math.floor(random() * NASTY_STRINGS.length)];
    if (leaf < 0.65) return null;
    if (leaf < 0.75) return random() < 0.5;
    if (leaf < 0.85) return random() < 0.5 ? "play" : [];
    return { x: NASTY_NUMBERS[Math.floor(random() * NASTY_NUMBERS.length)], y: Math.random() };
  }
  if (roll < 0.55) {
    return Array.from({ length: Math.floor(random() * 4) }, () => junk(random, depth + 1));
  }
  const out: Record<string, unknown> = {};
  const keys = ["type", "name", "version", "command", "playerId", "code", "size", "mapId", "fogMode", "unitIds", "x", "y", "tick", "resumeToken", "difficulty", "team", "spawnSlot"];
  for (let index = 0; index < 1 + Math.floor(random() * 4); index += 1) {
    out[keys[Math.floor(random() * keys.length)]] = junk(random, depth + 1);
  }
  return out;
}

function junkMessage(random: () => number): unknown {
  const message = junk(random) as Record<string, unknown> | null;
  if (message && typeof message === "object" && !Array.isArray(message)) {
    // Mostly a real message type with junk inside it: that is the shape that
    // gets furthest into the server before something has to say no.
    message.type = random() < 0.85 ? MESSAGE_TYPES[Math.floor(random() * MESSAGE_TYPES.length)] : junk(random, 2);
  }
  return message;
}

/* ------------------------------------------------------------------ */
/* A server with a live match                                          */
/* ------------------------------------------------------------------ */

const OPEN = 1;

interface FakeClient extends Client {
  inbox: ServerMessage[];
}

function connect(server: MatchServer, id: string, name = id): FakeClient {
  const inbox: ServerMessage[] = [];
  const client = {
    id,
    name,
    resumeToken: "",
    roomId: null,
    playerId: null,
    connectedAt: Date.now(),
    commandTimestamps: [],
    authenticated: false,
    inbox
  } as unknown as FakeClient;
  client.socket = {
    readyState: OPEN,
    send: (payload: string) => inbox.push(JSON.parse(payload) as ServerMessage),
    close: () => {}
  } as unknown as Client["socket"];
  server.registerClient(client, name);
  server.handleMessage(client, { type: "hello", name, version: PROTOCOL_VERSION });
  return client;
}

function liveMatch(seed: number): { server: MatchServer; host: FakeClient; state: () => any } {
  let sequence = 0;
  const server = new MatchServer({
    log: () => {},
    randomBytes: (size) => {
      sequence += 1;
      return Buffer.alloc(size, sequence);
    }
  });
  const host = connect(server, "host", "Vanguard");
  // A practice room seats a bot and starts immediately — a real match, running
  // the real command path, without needing a second socket.
  server.handleMessage(host, { type: "create-room", practice: true, difficulty: "normal" });
  expect(host.inbox.some((message) => message.type === "match-start")).toBe(true);

  // The room is reachable only through behaviour, so the state is read via the
  // snapshot the server sends: that is the contract, and it is enough.
  let clock = Date.now() + seed % 17;
  const advance = (ms = 100): void => {
    clock += ms;
    server.tick(clock);
  };
  for (let index = 0; index < 6; index += 1) advance();

  const snapshotOf = (): any => {
    for (let index = host.inbox.length - 1; index >= 0; index -= 1) {
      const message = host.inbox[index];
      if (message.type === "snapshot") return message.snapshot;
    }
    return null;
  };
  return { server, host, state: snapshotOf };
}

/* ------------------------------------------------------------------ */
/* Invariants                                                          */
/* ------------------------------------------------------------------ */

function finiteEverywhere(value: unknown, path = "$"): string | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? null : `${path} is ${value}`;
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const problem = finiteEverywhere(value[index], `${path}[${index}]`);
      if (problem) return problem;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      const problem = finiteEverywhere(entry, `${path}.${key}`);
      if (problem) return problem;
    }
  }
  return null;
}

describe("wire boundary fuzz", () => {
  it("parses or rejects hostile JSON without throwing", () => {
    const random = rng(0xa11ce);
    let parsed = 0;
    for (let index = 0; index < 3000; index += 1) {
      const payload = JSON.stringify(junkMessage(random)) ?? "null";
      const message = parseClientMessage(payload);
      if (message) parsed += 1;
    }
    // Truncated and malformed text is the other half of the surface.
    for (const payload of ["{", "}", "[]", "null", "", "undefined", "{'type':'hello'}", "\u0000", "{\"type\":1}"]) {
      expect(() => parseClientMessage(payload)).not.toThrow();
    }
    // The generator is producing messages the parser lets through; if it only
    // ever produced garbage, the server-facing cases below would test nothing.
    expect(parsed).toBeGreaterThan(0);
  });

  it("treats a hostile message like any other message: no throw, no state change", () => {
    const random = rng(0xb0b);
    const { server, host } = liveMatch(1);
    const stranger = connect(server, "stranger", "Stranger");

    // Rooms may only come from the two messages that legitimately make one.
    let roomRequests = 1;
    for (let index = 0; index < 600; index += 1) {
      const raw = JSON.stringify(junkMessage(random)) ?? "null";
      const message = parseClientMessage(raw);
      if (!message) continue;
      if (message.type === "create-room" || message.type === "find-match") roomRequests += 1;
      // A stranger has said hello, so half of these reach the lobby paths; the
      // host is mid-match, so the other half reach command handling.
      expect(() => server.handleMessage(stranger, message)).not.toThrow();
      expect(() => server.handleMessage(host, message)).not.toThrow();
    }

    // No room appeared without a message asking for one, and the host's match
    // is still a match: the junk did not knock it over or empty it out.
    expect(server.roomCount).toBeLessThanOrEqual(roomRequests);
    expect(server.roomCount).toBeGreaterThanOrEqual(1);

    // Every payload the server sent back is a real message, not `undefined`
    // stringified or a raw Error.
    const known = new Set([
      "welcome", "queue-status", "room", "room-closed", "match-start", "snapshot", "match-end",
      "opponent-left", "opponent-back", "error", "pong", "protocol-mismatch"
    ]);
    for (const message of [...host.inbox, ...stranger.inbox]) {
      expect(known.has((message as { type: string }).type)).toBe(true);
    }

    // And the server still does its job afterwards: the storm left a service
    // that can seat a new commander, not one that has to be restarted.
    const late = connect(server, "late", "Latecomer");
    server.handleMessage(late, { type: "create-room", practice: true, difficulty: "normal" });
    expect(late.inbox.some((message) => message.type === "match-start")).toBe(true);
  });

  it("never lets a command put a non-finite number into the simulation", () => {
    const random = rng(0xdead);
    const { server, host, state } = liveMatch(2);

    // Purely random objects are rejected long before coordinates matter, so
    // half the storm is *structurally valid* commands with poisoned numbers:
    // exactly what a modified client would send.
    // Only the host's own entities: a command naming a unit it does not own is
    // rejected wholesale, which would test the ownership check 400 times and
    // the coordinate check never.
    const opening = state();
    const mine = (entity: { ownerId: number }): boolean => entity.ownerId === host.playerId;
    const unitIds: number[] = opening.entities
      .filter((entity: { category: string; ownerId: number }) => entity.category === "unit" && mine(entity))
      .map((entity: { id: number }) => entity.id);
    const buildingIds: number[] = opening.entities
      .filter((entity: { category: string; ownerId: number }) => entity.category === "building" && mine(entity))
      .map((entity: { id: number }) => entity.id);
    // The storm is worthless if every command is rejected for the wrong reason.
    expect(unitIds.length).toBeGreaterThan(0);
    expect(buildingIds.length).toBeGreaterThan(0);
    const pick = <T,>(values: T[]): T => values[Math.floor(random() * values.length)] ?? (0 as T);
    const bad = (): number => pick(NASTY_NUMBERS);

    for (let index = 0; index < 400; index += 1) {
      const shapes = [
        { type: "move", unitIds, x: bad(), y: bad() },
        { type: "attack", unitIds, targetId: pick([...unitIds, bad()]) },
        { type: "set-rally", buildingId: pick(buildingIds), x: bad(), y: bad() },
        { type: "build", builderIds: unitIds, buildingKind: "barracks", tileX: bad(), tileY: bad() },
        { type: "produce", buildingId: pick(buildingIds), unitKind: "scout" },
        { type: "repair", builderIds: unitIds, targetId: pick(buildingIds) }
      ];
      const command = index % 2 === 0 ? pick(shapes) : (junk(random) ?? {});
      // The server allows 60 commands a second per client. This storm is meant
      // to reach the simulation, so it arrives spread over time rather than as
      // one burst the rate limiter would (correctly) discard.
      host.commandTimestamps.length = 0;
      server.handleMessage(host, { type: "command", command } as unknown as ClientMessage);
    }
    // Give the queue time to drain several times over.
    let clock = Date.now() + 2000;
    for (let index = 0; index < 60; index += 1) {
      clock += 100;
      server.tick(clock);
    }

    const snapshot = (
      [...host.inbox].reverse().find((message) => message.type === "snapshot") as
        | { snapshot: unknown }
        | undefined
    )?.snapshot;
    expect(snapshot).toBeDefined();
    // NaN in a position does not throw — it quietly spreads through every
    // subsequent tick and desyncs the match. This is the assertion that would
    // have caught it.
    expect(finiteEverywhere(snapshot)).toBeNull();
  });

  it("caps how many commanders one junk lobby can conjure", () => {
    const random = rng(0xc0de);
    const server = new MatchServer({ log: () => {}, randomBytes: (size) => Buffer.alloc(size, 3) });
    const host = connect(server, "host", "Vanguard");
    // A non-practice room stays in the lobby, which is where seats are edited.
    server.handleMessage(host, { type: "create-room" });

    for (let index = 0; index < 200; index += 1) {
      server.handleMessage(host, {
        type: "add-bot",
        team: junk(random) as never,
        spawnSlot: junk(random) as never,
        difficulty: junk(random) as never
      });
    }

    const room = [...host.inbox].reverse().find((message) => message.type === "room") as
      | { players: unknown[] }
      | undefined;
    expect(room).toBeDefined();
    expect(room!.players.length).toBeLessThanOrEqual(MAX_ROOM_PLAYERS);
  });
});
