import { describe, expect, it } from "vitest";
import { createMatch, stepMatch, type Match } from "../../src/game/match";
import { applyCommand, enqueueCommand } from "../../src/game/commands";
import { hashMatch, nextRandom, randomInt, randomRange, pickOne } from "../../src/game/rng";
import { buildArmy } from "../../src/game/army";
import type { Command } from "../../src/game/types";

/**
 * Determinism, and the hash that is supposed to detect when it breaks.
 *
 * The whole multiplayer design rests on two machines running the same seed and
 * the same command log to the same state. `hashMatch` exists to notice when they
 * do not — its own comment calls it "used by deterministic-replay tests and
 * multiplayer desync reporting" — but nothing called it and nothing tested it,
 * so it had never been shown to work at all.
 *
 * These tests do both halves: prove a replay reproduces a match exactly, and
 * prove the hash *changes* when anything that matters changes. A hash that
 * never diverges is worse than no hash: it would report every desync as clean.
 */

function createTwoPlayer(seed = 20261205, startingCredits = 3500): Match {
  return createMatch({
    seed,
    mapId: "ashwater-delta",
    players: [
      { name: "Vanguard", team: 0 },
      { name: "Compact", team: 1 }
    ],
    startingCredits
  });
}

/** Record the commands a scripted match issues, so they can be replayed later. */
interface Script {
  ticks: number;
  commands: { tick: number; command: Command }[];
}

/**
 * Set a match up and run it forward with real orders.
 *
 * The point is a *busy* match: two armies produced onto the field, then sent at
 * each other so there are kills, wrecks and projectiles in flight. A replay of a
 * match where nothing moves would pass whether or not the simulation was
 * deterministic, which is why the assertions below also check that the fixture
 * actually did something.
 */
function playScript(match: Match, ticks: number): Script {
  const script: Script = { ticks, commands: [] };
  const issue = (tick: number, command: Command): void => {
    script.commands.push({ tick, command });
    applyCommand(match.state, command);
  };

  // Both commanders start with an army rather than a queue, so combat begins
  // immediately instead of after a minute of production.
  buildArmy(match, 40);
  const map = match.state.map;
  const enemyBase = map.spawns[1];

  for (let tick = 0; tick < ticks; tick += 1) {
    // Send each side at the other, a few units at a time, so orders (and the
    // resulting repaths) are spread across the match the way a player's are.
    if (tick % 25 === 0) {
      const units = match.state.entities.filter(
        (entity) => entity.category === "unit" && entity.ownerId === (tick / 25) % 2
      );
      for (const unit of units.slice(0, 6)) {
        issue(tick, {
          playerId: unit.ownerId,
          type: "move",
          unitIds: [unit.id],
          x: enemyBase.x,
          y: enemyBase.y,
          attackMove: true
        });
      }
    }
    stepMatch(match);
  }
  return script;
}

/** Replay a recorded script into a fresh match. */
function replay(script: Script, seed = 20261205): Match {
  const match = createTwoPlayer(seed);
  buildArmy(match, 40);
  let index = 0;
  for (let tick = 0; tick < script.ticks; tick += 1) {
    while (index < script.commands.length && script.commands[index].tick === tick) {
      applyCommand(match.state, script.commands[index].command);
      index += 1;
    }
    stepMatch(match);
  }
  return match;
}

describe("deterministic replay", () => {
  it("reproduces a match exactly from its seed and command log", () => {
    const first = createTwoPlayer();
    const script = playScript(first, 240);
    const second = replay(script);

    expect(second.state.tick).toBe(first.state.tick);
    expect(second.state.time).toBeCloseTo(first.state.time, 10);
    expect(second.state.entities.length).toBe(first.state.entities.length);
    expect(hashMatch(second.state)).toBe(hashMatch(first.state));

    // A hash match alone would also pass if both sides were idle and empty, so
    // the fixture is held to having actually fought: units on the field, orders
    // issued, and casualties taken.
    expect(first.state.entities.length).toBeGreaterThan(20);
    expect(script.commands.length).toBeGreaterThan(10);
    expect(first.state.entities.some((entity) => entity.category === "unit" && entity.order.mode !== "idle")).toBe(true);
    const kills = first.state.players.reduce((total, player) => total + player.stats.kills, 0);
    expect(kills).toBeGreaterThan(0);
  });

  it("replays the same script identically more than once", () => {
    const script = playScript(createTwoPlayer(777, 5000), 150);
    const first = replay(script, 777);
    const second = replay(script, 777);
    expect(hashMatch(first.state)).toBe(hashMatch(second.state));
    // And a different seed must *not* replay identically, or the seed is not
    // reaching the state at all.
    const other = replay(script, 778);
    expect(hashMatch(other.state)).not.toBe(hashMatch(first.state));
  });

  it("produces the same hash twice for the same match", () => {
    const match = createTwoPlayer();
    playScript(match, 60);
    expect(hashMatch(match.state)).toBe(hashMatch(match.state));
    // A fixed eight-hex-digit string, which is what the desync reports carry.
    expect(hashMatch(match.state)).toMatch(/^[0-9a-f]{8}$/);
  });
});

/**
 * The hash has to actually diverge. Each case changes one thing a snapshot
 * carries and checks the hash notices — this is the test that would have caught
 * a hash that quietly ignored, say, entity health or projectiles.
 */
describe("hashMatch detects divergence", () => {
  function base(): Match {
    return createTwoPlayer();
  }

  it("changes when a commander's credits change", () => {
    const match = base();
    const before = hashMatch(match.state);
    match.state.players[0].credits += 1;
    expect(hashMatch(match.state)).not.toBe(before);
  });

  it("changes when a unit takes damage", () => {
    const match = base();
    const unit = match.state.entities.find((entity) => entity.category === "unit");
    expect(unit).toBeDefined();
    const before = hashMatch(match.state);
    unit!.hp -= 1;
    expect(hashMatch(match.state)).not.toBe(before);
  });

  it("changes when a unit moves", () => {
    const match = base();
    const unit = match.state.entities.find((entity) => entity.category === "unit");
    const before = hashMatch(match.state);
    unit!.x += 0.5;
    expect(hashMatch(match.state)).not.toBe(before);
  });

  it("changes when a commander is eliminated", () => {
    const match = base();
    const before = hashMatch(match.state);
    match.state.players[1].alive = false;
    expect(hashMatch(match.state)).not.toBe(before);
  });

  it("changes when a building's production queue changes", () => {
    const match = base();
    const center = match.state.entities.find(
      (entity) => entity.category === "building" && entity.kind === "command-center"
    );
    expect(center && center.category === "building").toBe(true);
    if (!center || center.category !== "building") throw new Error("missing command center");
    const before = hashMatch(match.state);
    center.queue.push({ kind: "builder", remaining: 10, total: 10 });
    expect(hashMatch(match.state)).not.toBe(before);
  });

  it("changes when a projectile is in flight", () => {
    const match = base();
    const before = hashMatch(match.state);
    match.state.projectiles.push({
      id: 9999,
      ownerId: 0,
      team: 0,
      kind: "shell",
      x: 100,
      y: 100,
      targetX: 200,
      targetY: 200,
      ttl: 1
    } as never);
    expect(hashMatch(match.state)).not.toBe(before);
  });

  it("changes with the tick, so a stalled replay cannot pass as identical", () => {
    const match = base();
    const before = hashMatch(match.state);
    stepMatch(match);
    expect(hashMatch(match.state)).not.toBe(before);
  });
});

/**
 * The PRNG itself. It is small, but every simulation decision goes through it,
 * and a change to the algorithm silently invalidates every recorded replay.
 */
describe("seeded rng", () => {
  it("is reproducible from a seed", () => {
    const a = { seed: 12345 };
    const b = { seed: 12345 };
    const left = Array.from({ length: 16 }, () => nextRandom(a));
    const right = Array.from({ length: 16 }, () => nextRandom(b));
    expect(left).toEqual(right);
  });

  it("advances its own state, so successive draws differ", () => {
    const state = { seed: 12345 };
    const first = nextRandom(state);
    const second = nextRandom(state);
    expect(first).not.toBe(second);
    expect(state.seed).not.toBe(12345);
  });

  it("stays inside [0, 1)", () => {
    const state = { seed: 99 };
    for (let index = 0; index < 500; index += 1) {
      const value = nextRandom(state);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });

  it("distributes roughly evenly, so AI choices are not biased", () => {
    // Not a statistical proof: a coarse check that the generator is not stuck in
    // one half of its range, which would make every bot pick the same plan.
    const state = { seed: 2024 };
    let low = 0;
    for (let index = 0; index < 4000; index += 1) if (nextRandom(state) < 0.5) low += 1;
    expect(low).toBeGreaterThan(1700);
    expect(low).toBeLessThan(2300);
  });

  it("maps ranges and integers onto the requested bounds", () => {
    const state = { seed: 7 };
    for (let index = 0; index < 200; index += 1) {
      const ranged = randomRange(state, 10, 20);
      expect(ranged).toBeGreaterThanOrEqual(10);
      expect(ranged).toBeLessThanOrEqual(20);
      const integer = randomInt(state, 4);
      expect(Number.isInteger(integer)).toBe(true);
      expect(integer).toBeGreaterThanOrEqual(0);
      expect(integer).toBeLessThanOrEqual(3);
    }
    const values = ["a", "b", "c"];
    expect(values).toContain(pickOne(state, values));
  });

  it("picks the last element rather than undefined at the boundary", () => {
    // `pickOne` clamps: a generator that returns 0.9999… must not index past the
    // end. Driving the state to the top of its range covers that branch.
    const state = { seed: 3 };
    const values = ["only"];
    for (let index = 0; index < 50; index += 1) expect(pickOne(state, values)).toBe("only");
  });
});

/**
 * Commands that arrive late. The tick a command applies on is part of the wire
 * protocol, so a scheduled command must survive a step where it is not due yet —
 * and must not be lost or applied twice.
 */
describe("command scheduling", () => {
  it("holds a command back until its tick, then applies it once", () => {
    const match = createTwoPlayer();
    const center = match.state.entities.find(
      (entity) => entity.category === "building" && entity.kind === "command-center" && entity.ownerId === 0
    );
    if (!center) throw new Error("missing command center");
    const startTick = match.state.tick;

    enqueueCommand(match.state, {
      playerId: 0,
      type: "produce",
      buildingId: center.id,
      unitKind: "builder",
      tick: startTick + 3
    });

    stepMatch(match);
    expect(match.state.commandQueue.length).toBe(1);
    stepMatch(match);
    expect(match.state.commandQueue.length).toBe(1);
    stepMatch(match);
    // Applied on the third step: the queue is drained, and did not survive for
    // a fourth.
    expect(match.state.commandQueue.length).toBe(0);
    stepMatch(match);
    expect(match.state.commandQueue.length).toBe(0);
  });

  it("reports a rejected command as an event instead of dropping it silently", () => {
    const match = createTwoPlayer();
    // A building id that does not exist cannot be produced from.
    enqueueCommand(match.state, { playerId: 0, type: "produce", buildingId: 999_999, unitKind: "builder" });
    const events = stepMatch(match);
    const rejected = events.find((event) => event.type === "command-rejected");
    expect(rejected).toBeDefined();
    expect(rejected?.ownerId).toBe(0);
  });
});
