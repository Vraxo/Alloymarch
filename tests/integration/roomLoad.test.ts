import { beforeEach, describe, expect, it } from "vitest";
import { MatchServer } from "../../server/multiplayer/matchServer";
import type { Client } from "../../server/core/types";
import { PROTOCOL_VERSION } from "../../src/multiplayer/protocol";
import type { ClientMessage, ServerMessage } from "../../src/multiplayer/protocol";
import type { MatchSnapshot, Vec2 } from "../../src/game/types";

/**
 * Many rooms, one server.
 *
 * `matchServer.test.ts` drives a single room, which is where the interesting
 * refusals live. It cannot see the thing that only appears with several rooms
 * in flight: `tick()` walks every room and hands each a slice of the same
 * elapsed time, and rooms share one process, one event loop and one clock. A
 * room that gets more than its share, or state that leaks across a room
 * boundary, is invisible to every single-room test in the suite.
 *
 * Two properties are pinned here, both deterministic:
 *
 *   - **Lockstep.** Every room is given the same elapsed time, so every room
 *     must reach the same tick. A room that falls behind is a room whose
 *     players see the match run slow, and if it keeps happening they see a
 *     desync.
 *   - **Isolation.** Two rooms started from the *same seed* are identical until
 *     something differs. A command issued to one commander must move that room
 *     and leave its twin untouched — the strongest isolation statement available
 *     without reading private state, because it compares two matches that began
 *     life indistinguishable.
 *
 * How long a tick takes is reported, not asserted beyond a generous ceiling: a
 * wall-clock number on a shared runner is noise, and this file's job is
 * correctness. The number is in the failure message when something is badly
 * wrong, which is the only time it matters.
 */

const OPEN = 1;
const ROOMS = 8;
const TICK_MS = 100;
const TICKS = 60;

interface FakeClient extends Client {
  inbox: ServerMessage[];
}

/**
 * A byte source with a fixed seed draw.
 *
 * The server asks it for 4 bytes when it seeds a room and 24 when it mints a
 * resume token. Pinning the seed draw — and varying everything else, so two
 * commanders never share a token — makes every room in this file start from
 * the same map and the same starting units, which is what turns "these two
 * rooms differ" into evidence that a command crossed a boundary.
 */
function makeServer(seedBytes?: number): MatchServer {
  let sequence = 0;
  return new MatchServer({
    log: () => {},
    randomBytes: (size) => {
      if (size === 4 && seedBytes !== undefined) return Buffer.alloc(size, seedBytes);
      sequence += 1;
      return Buffer.alloc(size, sequence);
    }
  });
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

function send(server: MatchServer, client: FakeClient, message: ClientMessage): void {
  server.handleMessage(client, message);
}

/**
 * Seat two commanders and start the match. The same map for every room, so the
 * only thing that differs between rooms is the seed the server draws.
 */
function openDuel(server: MatchServer, index: number, mapId = "dust-basin"): { host: FakeClient; guest: FakeClient } {
  const host = connect(server, `host-${index}`, `Host ${index}`);
  const guest = connect(server, `guest-${index}`, `Guest ${index}`);
  send(server, host, { type: "create-room", mapId });
  const code = (host.inbox.find((message) => message.type === "room") as { code: string }).code;
  send(server, guest, { type: "join-room", code });
  send(server, host, { type: "start-match" });
  expect(host.inbox.some((message) => message.type === "match-start")).toBe(true);
  return { host, guest };
}

function snapshotOf(client: FakeClient): MatchSnapshot | null {
  for (let index = client.inbox.length - 1; index >= 0; index -= 1) {
    const message = client.inbox[index];
    if (message.type === "snapshot") return message.snapshot;
  }
  const start = client.inbox.find((message) => message.type === "match-start");
  return start ? (start as { info: { snapshot: MatchSnapshot } }).info.snapshot : null;
}

/** Positions of every entity, as a comparable string. Fog-filtered by design. */
function fingerprint(snapshot: MatchSnapshot): string {
  return snapshot.entities
    .map((entity) => `${entity.id}:${entity.x.toFixed(2)},${entity.y.toFixed(2)},${entity.hp.toFixed(0)}`)
    .join("|");
}

describe("several rooms under one server", () => {
  let server: MatchServer;
  let clock: number;

  beforeEach(() => {
    server = makeServer(0x11);
    clock = Date.now();
  });

  function advance(ms = TICK_MS): void {
    clock += ms;
    server.tick(clock);
  }

  /**
   * Restart the test clock once every room exists.
   *
   * A room stamps `lastUpdate` with the real clock when it is created, and
   * building eight rooms takes tens of milliseconds. Starting the fake clock
   * before that would hand the later rooms a negative elapsed time on their
   * first tick — an artefact of the harness showing up as a "desync" that the
   * server had nothing to do with.
   */
  function startClock(): void {
    clock = Date.now();
  }

  it("advances every room in lockstep, whatever the room count", () => {
    const duels = Array.from({ length: ROOMS }, (_, index) => openDuel(server, index));
    expect(server.roomCount).toBe(ROOMS);
    startClock();

    /*
     * Warm up before measuring. A room stamps `lastUpdate` when it is created,
     * so the first slice a room receives is "everything since it was built" —
     * which is longer for the room built first. One tick later every room has
     * been stamped with the same `now`, and from there the slices are identical.
     * Comparing deltas from that point is measuring the server; comparing
     * absolute ticks from zero is measuring how long `openDuel` took.
     */
    for (let tick = 0; tick < 4; tick += 1) advance();
    const before = duels.map(({ host }) => snapshotOf(host)!.tick);

    for (let tick = 0; tick < TICKS; tick += 1) advance();
    const deltas = duels.map(({ host }, index) => snapshotOf(host)!.tick - before[index]);

    // Same elapsed slice for every room, so the same number of fixed steps.
    // A step is a third of a second and 100 ms is not a multiple of it, so the
    // accumulator can land a room one step either side; more than that means a
    // room was starved, which is the failure this test exists for.
    expect(Math.max(...deltas) - Math.min(...deltas)).toBeLessThanOrEqual(1);
    expect(Math.min(...deltas)).toBeGreaterThan(TICKS * 2);
  });

  it("keeps rooms isolated: a command in one moves that room and not its twin", () => {
    /*
     * Two rooms from a byte-identical seed. The server draws a seed per room
     * from its byte source, and both rooms consume the same sequence, so they
     * start life with the same map, the same seats and the same starting units.
     * Anything that separates them afterwards came from a command — which makes
     * this a sharper test of isolation than comparing two arbitrary rooms.
     */
    const quiet = openDuel(server, 0);
    const loud = openDuel(server, 1);
    expect(loud.host.playerId).toBe(quiet.host.playerId);

    // Both rooms were dealt the same seed, so their opening snapshots describe
    // the same match. Taken before any tick, while both are still at tick 0:
    // comparing them one slice later compares two clocks, not two rooms.
    expect(fingerprint(snapshotOf(loud.host)!)).toBe(fingerprint(snapshotOf(quiet.host)!));

    for (let tick = 0; tick < 4; tick += 1) advance();

    const loudBefore = snapshotOf(loud.host)!;

    // Order one commander's units somewhere else, in the *loud* room only.
    const mover = loudBefore.entities.find((entity) => entity.category === "unit" && entity.ownerId === loud.host.playerId);
    expect(mover).toBeDefined();
    send(server, loud.host, {
      type: "command",
      command: {
        type: "move",
        playerId: loud.host.playerId!,
        tick: loudBefore.tick + 1,
        unitIds: [mover!.id],
        x: 300,
        y: 300
      }
    } as ClientMessage);

    // Wait until the room has actually stepped past the command's tick. A step
    // is 333 ms and a slice is 100 ms, so "one slice" is neither one step nor
    // the same number of steps in two rooms built milliseconds apart; asserting
    // on that is asserting on the clock.
    let stepped = loudBefore.tick;
    for (let guard = 0; guard < 20 && stepped <= loudBefore.tick; guard += 1) {
      advance();
      stepped = snapshotOf(loud.host)!.tick;
    }
    expect(stepped).toBeGreaterThan(loudBefore.tick);

    const quietAfter = snapshotOf(quiet.host)!;
    const loudAfter = snapshotOf(loud.host)!;
    // The two rooms may sit one step apart, and that is the server handing out
    // slices fairly, not a fault.
    expect(Math.abs(loudAfter.tick - quietAfter.tick)).toBeLessThanOrEqual(1);

    // The order crossed into exactly one room, and the evidence is the goal
    // rather than a position: positions depend on how many steps each room has
    // taken, a goal is set by the command itself.
    const target = { x: 300, y: 300 };
    /** Distance from the move destination to a unit's standing order, if any. */
    const offset = (snapshot: MatchSnapshot, id: number): number => {
      const entity = snapshot.entities.find((candidate) => candidate.id === id);
      const goal: Vec2 | null = entity?.category === "unit" ? entity.order.goal : null;
      return goal ? Math.hypot(goal.x - target.x, goal.y - target.y) : Number.POSITIVE_INFINITY;
    };
    // The command was worth issuing: the unit was not already headed there.
    expect(offset(loudBefore, mover!.id)).toBeGreaterThan(40);
    expect(offset(loudAfter, mover!.id)).toBeLessThan(40);
    // The twin, running the same bot from the same seed, never saw the order.
    expect(offset(quietAfter, mover!.id)).toBeGreaterThan(40);

    // And the quiet room is still exactly the quiet room: its units are where
    // its own simulation put them, not where the other room's order would.
    const quietUnit = quietAfter.entities.find((entity) => entity.id === mover!.id);
    expect(quietUnit).toBeDefined();
    expect(quietUnit!.x).not.toBe(300);
  });

  it("runs eight rooms without the tick cost collapsing", () => {
    const duels = Array.from({ length: ROOMS }, (_, index) => openDuel(server, index));
    startClock();
    // Let the bots and the economy get going before measuring.
    for (let tick = 0; tick < 40; tick += 1) advance();

    const started = performance.now();
    for (let tick = 0; tick < 40; tick += 1) advance();
    const perTick = (performance.now() - started) / 40;

    // Generous on purpose: this is a shape check for something quadratic, not a
    // benchmark. A room loop that went sideways costs hundreds of milliseconds
    // a tick, not twenty.
    expect(perTick, `${perTick.toFixed(2)} ms per tick across ${ROOMS} rooms`).toBeLessThan(50);
    console.log(`  ${ROOMS} rooms: ${perTick.toFixed(2)} ms per tick, ${snapshotOf(duels[0].host)!.entities.length} entities in the first`);
  });

  it("does not let one room's finished match stop the others", () => {
    const duels = Array.from({ length: ROOMS }, (_, index) => openDuel(server, index));
    startClock();
    for (let tick = 0; tick < 4; tick += 1) advance();

    // Surrender ends a room; the others must carry on at the same rate.
    send(server, duels[0].guest, { type: "surrender" });
    const survivors = duels.slice(1).map(({ host }) => snapshotOf(host)!.tick);

    for (let tick = 0; tick < 10; tick += 1) advance();

    const after = duels.slice(1).map(({ host }) => snapshotOf(host)!.tick);
    for (const [index, tick] of after.entries()) expect(tick).toBeGreaterThan(survivors[index]);
    // The room that ended is still a room — it has a result to show — but it is
    // not simulating, and it must not have thrown the loop off.
    expect(server.roomCount).toBe(ROOMS);
  });
});
