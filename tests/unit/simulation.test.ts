import { describe, expect, it } from "vitest";
import { createMatch, stepMatch } from "../../src/game/match";
import { applyCommand } from "../../src/game/commands";
import { createBuildingEntity, createUnitEntity } from "../../src/game/structures";
import { acquireTarget, tryFireAtTarget } from "../../src/game/combat";
import { createSimContext } from "../../src/game/context";
import { unitDefinition } from "../../src/content/units";
import { createSnapshot } from "../../src/game/snapshot";
import { SIM_HZ } from "../../src/game/constants";
import type { Command, UnitState } from "../../src/game/types";

function twoPlayers(seed = 20261205) {
  return createMatch({
    seed,
    mapId: "rusted-pass",
    players: [{ name: "Vanguard" }, { name: "Compact" }],
    startingCredits: 3500
  });
}

function run(match: ReturnType<typeof createMatch>, ticks: number, onTick?: (tick: number) => void): void {
  for (let tick = 0; tick < ticks; tick += 1) {
    stepMatch(match);
    onTick?.(tick);
  }
}

describe("deterministic simulation", () => {
  it("assigns a factory destination to every unit it produces", () => {
    const match = twoPlayers(5150);
    const center = match.state.entities.find(
      (entity) => entity.category === "building" && entity.ownerId === 0 && entity.kind === "command-center"
    );
    expect(center).toBeDefined();
    if (!center || center.category !== "building") throw new Error("missing command center");
    const destination = { x: match.state.map.spawns[1].x, y: match.state.map.spawns[1].y };
    center.rally = { ...destination };
    const before = new Set(match.state.entities.map((entity) => entity.id));
    const queued = applyCommand(match.state, { playerId: 0, type: "produce", buildingId: center.id, unitKind: "builder" });
    expect(queued.ok).toBe(true);

    run(match, SIM_HZ * 8);
    const produced = match.state.entities.find(
      (entity): entity is UnitState =>
        entity.category === "unit" && entity.ownerId === 0 && entity.kind === "builder" && !before.has(entity.id)
    );
    expect(produced).toBeDefined();
    expect(produced!.order.mode).toBe("move");
    expect(produced!.order.goal).toEqual(destination);
  });

  it("produces identical worlds from the same seed", () => {
    const a = twoPlayers(4242);
    const b = twoPlayers(4242);
    expect(a.state.map.terrain).toEqual(b.state.map.terrain);
    expect(a.state.entities.map((entity) => [entity.id, entity.kind, entity.ownerId, entity.x, entity.y])).toEqual(
      b.state.entities.map((entity) => [entity.id, entity.kind, entity.ownerId, entity.x, entity.y])
    );
    expect(a.state.counts).toEqual(b.state.counts);
  });

  it("advances two independent matches to identical snapshots under identical orders", () => {
    const a = twoPlayers(77);
    const b = twoPlayers(77);

    const orders = (match: ReturnType<typeof createMatch>): Command[] => {
      const scout = match.state.entities.find(
        (entity): entity is UnitState => entity.category === "unit" && entity.ownerId === 0 && entity.kind === "scout"
      );
      const builder = match.state.entities.find(
        (entity): entity is UnitState => entity.category === "unit" && entity.ownerId === 0 && entity.kind === "builder"
      );
      expect(scout).toBeDefined();
      expect(builder).toBeDefined();
      return [
        { playerId: 0, type: "move", unitIds: [scout!.id], x: 1200, y: 1400 },
        { playerId: 0, type: "move", unitIds: [builder!.id], x: 1000, y: 1500 }
      ];
    };

    for (const command of orders(a)) a.state.commandQueue.push({ ...command, tick: 1 });
    for (const command of orders(b)) b.state.commandQueue.push({ ...command, tick: 1 });

    run(a, SIM_HZ * 20);
    run(b, SIM_HZ * 20);

    expect(a.state.tick).toBe(SIM_HZ * 20);
    expect(JSON.stringify(createSnapshot(a.state, null))).toBe(JSON.stringify(createSnapshot(b.state, null)));
  });

  it("changes terrain generation when the seed changes", () => {
    const a = twoPlayers(1);
    const b = twoPlayers(2);
    expect(a.state.map.terrain).not.toEqual(b.state.map.terrain);
  });

  it("keeps simulating the economy at a fixed rate", () => {
    const match = twoPlayers(9);
    const start = match.state.players[0].credits;
    run(match, SIM_HZ * 2);
    const twoSeconds = match.state.players[0].credits;
    run(match, SIM_HZ * 2);
    const fourSeconds = match.state.players[0].credits;

    expect(match.state.players[0].income).toBeGreaterThan(0);
    expect(twoSeconds).toBeGreaterThan(start);
    expect(fourSeconds).toBeGreaterThan(twoSeconds);
    expect(fourSeconds - start).toBeCloseTo(2 * (twoSeconds - start), 0);
  });

  it("ends the match when a player loses every structure", () => {
    const match = twoPlayers(11);
    const enemyBuildings = match.state.entities.filter((entity) => entity.category === "building" && entity.ownerId === 1);
    expect(enemyBuildings.length).toBeGreaterThan(0);

    // Simulate the final structures falling: what matters here is the
    // elimination rule, not the damage pipeline (covered by combat tests).
    match.state.entities = match.state.entities.filter(
      (entity) => !(entity.category === "building" && entity.ownerId === 1)
    );
    match.state.counts.entities = match.state.entities.length;

    run(match, 2);
    expect(match.state.phase).toBe("finished");
    expect(match.state.winnerTeam).toBe(0);
    expect(match.state.players[1].alive).toBe(false);
  });
});

describe("mobile fire and engineer repair", () => {
  it("keeps a tank firing while it repositions", () => {
    const match = twoPlayers(61);
    const state = match.state;
    const attacker = createUnitEntity(state, 0, "tank", 1200, 1200);
    attacker.order.mode = "move";
    attacker.order.goal = { x: 2200, y: 1200 };
    const target = createUnitEntity(state, 1, "tank", 1330, 1200);
    state.entities.push(attacker, target);

    run(match, SIM_HZ * 3);
    expect(attacker.order.mode).toBe("move");
    expect(target.hp).toBeLessThan(target.maxHp);
  });

  it("respects requiresStop for artillery while moving", () => {
    const match = twoPlayers(62);
    const state = match.state;
    const artillery = createUnitEntity(state, 0, "artillery", 1200, 1200);
    artillery.order.mode = "move";
    artillery.order.goal = { x: 2200, y: 1200 };
    const target = createUnitEntity(state, 1, "tank", 1500, 1200);
    state.entities.push(artillery, target);

    run(match, SIM_HZ);
    expect(target.hp).toBe(target.maxHp);
  });

  it("does not let enemies acquire a planned structure as a target", () => {
    const match = twoPlayers(64);
    const state = match.state;
    const site = createBuildingEntity(state, 1, "turret", 28, 28);
    const tank = createUnitEntity(state, 0, "tank", site.x, site.y + 90);
    state.entities = [site, tank];

    const weapon = unitDefinition("tank").weapon;
    expect(weapon).toBeDefined();
    const planned = createSimContext(state, match.nav);
    expect(acquireTarget(planned, tank, weapon!)).toBeNull();
    expect(tryFireAtTarget(planned, tank, site, weapon!)).toBe(false);

    site.buildProgress = 0.01;
    const started = createSimContext(state, match.nav);
    expect(acquireTarget(started, tank, weapon!)?.id).toBe(site.id);
  });

  it("lets engineers repair a friendly unit and sends the repair order", () => {
    const match = twoPlayers(63);
    const state = match.state;
    const builder = createUnitEntity(state, 0, "builder", 1200, 1200);
    const wounded = createUnitEntity(state, 0, "tank", 1240, 1200);
    wounded.hp = 100;
    state.entities.push(builder, wounded);

    const result = applyCommand(state, {
      playerId: 0,
      type: "repair",
      builderIds: [builder.id],
      targetId: wounded.id
    });
    expect(result.ok).toBe(true);
    run(match, SIM_HZ * 2);
    expect(wounded.hp).toBeGreaterThan(100);
    expect(builder.order.mode).toBe("repair");
  });
});

describe("repair bay aura", () => {
  it("heals nearby troops and accelerates unfinished structures", () => {
    const match = twoPlayers(31);
    const state = match.state;
    const bay = createBuildingEntity(state, 0, "repair-bay", 18, 18);
    bay.built = true;
    bay.level = 1;
    state.entities.push(bay);

    const site = createBuildingEntity(state, 0, "land-factory", 18, 22);
    // A site must already be started; repair bays do not turn plans into work.
    site.buildProgress = 0.01;
    state.entities.push(site);

    const wounded = createUnitEntity(state, 0, "builder", bay.x + 40, bay.y);
    wounded.hp = 50;
    state.entities.push(wounded);

    run(match, SIM_HZ * 2);
    expect(site.buildProgress).toBeGreaterThan(0.05);
    expect(wounded.hp).toBeGreaterThan(50);
  });
});

describe("hits read as hits", () => {
  it("draws a compact burst, not a full explosion, for a command centre missile", () => {
    // The command centre's defensive missiles splash 45 units and fire about
    // every 1.8 s. Drawn as a full explosion each time — fireball, shockwave
    // ring, dynamic light and debris for 0.85 s — a base under attack became a
    // strobe that read louder than a building actually dying.
    const match = twoPlayers(71);
    const state = match.state;
    const centre = state.entities.find(
      (entity) => entity.category === "building" && entity.kind === "command-center" && entity.ownerId === 1
    )!;
    const target = createUnitEntity(state, 0, "tank", centre.x + 300, centre.y);
    state.entities.push(target);
    state.effects = [];

    const kinds = new Set<string>();
    run(match, SIM_HZ * 4, () => {
      for (const effect of state.effects) kinds.add(effect.kind);
    });
    expect(target.hp).toBeLessThan(target.maxHp);
    expect(kinds).toContain("burst");
    expect(kinds).not.toContain("explosion");
  });

  it("still draws a full explosion for artillery, which really does level ground", () => {
    const match = twoPlayers(72);
    const state = match.state;
    // Artillery splashes 95 units: a genuine blast, not a burst.
    expect(unitDefinition("artillery").weapon!.splashRadius).toBeGreaterThanOrEqual(80);
    const attacker = createUnitEntity(state, 0, "artillery", 1200, 1200);
    const target = createUnitEntity(state, 1, "tank", 1260, 1200);
    state.entities.push(attacker, target);
    state.effects = [];

    const kinds = new Set<string>();
    run(match, SIM_HZ * 6, () => {
      for (const effect of state.effects) kinds.add(effect.kind);
    });
    expect(kinds).toContain("explosion");
  });
});
