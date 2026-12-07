import { describe, expect, it } from "vitest";
import { applyCommand, validateCommand } from "../../src/game/commands";
import { createMatch, stepMatch } from "../../src/game/match";
import { buildingDefinition, buildingLevel } from "../../src/content/buildings";
import { createBuildingEntity } from "../../src/game/structures";
import { unitDefinition } from "../../src/content/units";
import { SIM_HZ } from "../../src/game/constants";
import { type BuildingState, type MatchState, type UnitState } from "../../src/game/types";

function match(): ReturnType<typeof createMatch> {
  return createMatch({
    seed: 2468,
    mapId: "dust-basin",
    players: [{ name: "Vanguard" }, { name: "Compact" }],
    startingCredits: 5000
  });
}

function unitsOf(state: MatchState, ownerId: number, kind: UnitState["kind"]): UnitState[] {
  return state.entities.filter(
    (entity): entity is UnitState => entity.category === "unit" && entity.ownerId === ownerId && entity.kind === kind
  );
}

function commandCenterOf(state: MatchState, ownerId: number): BuildingState {
  const center = state.entities.find(
    (entity): entity is BuildingState =>
      entity.category === "building" && entity.ownerId === ownerId && entity.kind === "command-center"
  );
  if (!center) throw new Error("missing command center");
  return center;
}

/** Every resource-pool tile doubles as a one-cell extractor anchor. */
function poolAnchors(state: MatchState): { tileX: number; tileY: number }[] {
  return state.map.pools.map((pool) => ({ tileX: pool.x, tileY: pool.y }));
}

function poolAnchor(state: MatchState): { tileX: number; tileY: number } {
  const [first] = poolAnchors(state);
  if (!first) throw new Error("map has no resource pool");
  return first;
}

describe("player orders", () => {
  it("refuses to command another player's units", () => {
    const game = match();
    const enemyScout = unitsOf(game.state, 1, "scout")[0];
    expect(enemyScout).toBeDefined();
    const error = validateCommand(game.state, {
      playerId: 0,
      type: "move",
      unitIds: [enemyScout.id],
      x: 800,
      y: 800
    });
    expect(error).toMatch(/do not own/i);
  });

  it("moves a selected builder toward the ordered point", () => {
    const game = match();
    const builder = unitsOf(game.state, 0, "builder")[0];
    const before = Math.hypot(builder.x - 900, builder.y - 900);

    const result = applyCommand(game.state, {
      playerId: 0,
      type: "move",
      unitIds: [builder.id],
      x: 900,
      y: 900
    });
    expect(result.ok).toBe(true);

    for (let tick = 0; tick < SIM_HZ * 6; tick += 1) stepMatch(game);
    const after = Math.hypot(builder.x - 900, builder.y - 900);
    expect(after).toBeLessThan(before);
  });

  it("queues production and charges the unit cost", () => {
    const game = match();
    const center = commandCenterOf(game.state, 0);
    const player = game.state.players[0];
    const cost = unitDefinition("builder").cost;
    const before = player.credits;

    const result = applyCommand(game.state, { playerId: 0, type: "produce", buildingId: center.id, unitKind: "builder" });
    expect(result.ok).toBe(true);
    expect(center.queue).toHaveLength(1);
    expect(player.credits).toBe(before - cost);
  });

  it("rejects units that a structure cannot produce", () => {
    const game = match();
    const center = commandCenterOf(game.state, 0);
    const result = applyCommand(game.state, { playerId: 0, type: "produce", buildingId: center.id, unitKind: "heavy-tank" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/cannot build/i);
  });

  it("cancels a queued unit and refunds it", () => {
    const game = match();
    const center = commandCenterOf(game.state, 0);
    const player = game.state.players[0];
    const before = player.credits;
    applyCommand(game.state, { playerId: 0, type: "produce", buildingId: center.id, unitKind: "scout" });

    const result = applyCommand(game.state, { playerId: 0, type: "cancel-production", buildingId: center.id, index: 0 });
    expect(result.ok).toBe(true);
    expect(center.queue).toHaveLength(0);
    expect(player.credits).toBe(before);
  });
});

describe("construction rules", () => {
  it("builds an extractor on a resource pool and upgrades it a tier", () => {
    const game = match();
    const builder = unitsOf(game.state, 0, "builder")[0];
    const anchor = poolAnchor(game.state);
    const player = game.state.players[0];
    const before = player.credits;

    const result = applyCommand(game.state, {
      playerId: 0,
      type: "build",
      builderIds: [builder.id],
      buildingKind: "extractor",
      tileX: anchor.tileX,
      tileY: anchor.tileY
    });
    expect(result.ok).toBe(true);
    expect(player.credits).toBe(before - buildingDefinition("extractor").cost);

    const extractor = game.state.entities.find(
      (entity): entity is BuildingState => entity.category === "building" && entity.kind === "extractor"
    );
    expect(extractor).toBeDefined();
    expect(extractor!.built).toBe(false);
    expect(extractor!.level).toBe(1);

    // Complete the structure without waiting for the builder to walk there.
    extractor!.built = true;
    extractor!.buildProgress = 1;
    extractor!.level = 1;
    extractor!.hp = extractor!.maxHp;

    const incomeBefore = player.income;
    const upgrade = applyCommand(game.state, { playerId: 0, type: "upgrade", buildingId: extractor!.id });
    expect(upgrade.ok).toBe(true);
    expect(extractor!.upgrade).not.toBeNull();

    for (let tick = 0; tick < SIM_HZ * 26; tick += 1) stepMatch(game);
    expect(extractor!.level).toBe(2);
    expect(player.income).toBeGreaterThan(incomeBefore);
  });

  it("queues a second build behind the active site and promotes it on completion", () => {
    const game = match();
    const builder = unitsOf(game.state, 0, "builder")[0];
    const [first, second] = poolAnchors(game.state);
    expect(first).toBeDefined();
    expect(second).toBeDefined();

    expect(
      applyCommand(game.state, {
        playerId: 0,
        type: "build",
        builderIds: [builder.id],
        buildingKind: "extractor",
        tileX: first.tileX,
        tileY: first.tileY
      }).ok
    ).toBe(true);
    expect(
      applyCommand(game.state, {
        playerId: 0,
        type: "build",
        builderIds: [builder.id],
        buildingKind: "extractor",
        tileX: second.tileX,
        tileY: second.tileY,
        queue: true
      }).ok
    ).toBe(true);

    const sites = game.state.entities.filter(
      (entity): entity is BuildingState => entity.category === "building" && entity.ownerId === 0 && entity.kind === "extractor"
    );
    expect(sites).toHaveLength(2);
    expect(builder.order.targetId).toBe(sites[0].id);
    expect(builder.jobQueue).toEqual([{ type: "build", targetId: sites[1].id }]);

    // Finishing the active site hands the builder to the queued one.
    sites[0].built = true;
    sites[0].buildProgress = 1;
    sites[0].hp = sites[0].maxHp;
    for (let tick = 0; tick < 3; tick += 1) stepMatch(game);

    expect(builder.order.mode).toBe("build");
    expect(builder.order.targetId).toBe(sites[1].id);
    expect(builder.jobQueue).toHaveLength(0);
  });

  it("abandons queued work when a new job is issued without queue", () => {
    const game = match();
    const builder = unitsOf(game.state, 0, "builder")[0];
    const [first, second, third] = poolAnchors(game.state);

    applyCommand(game.state, {
      playerId: 0,
      type: "build",
      builderIds: [builder.id],
      buildingKind: "extractor",
      tileX: first.tileX,
      tileY: first.tileY
    });
    applyCommand(game.state, {
      playerId: 0,
      type: "build",
      builderIds: [builder.id],
      buildingKind: "extractor",
      tileX: second.tileX,
      tileY: second.tileY,
      queue: true
    });
    expect(builder.jobQueue).toHaveLength(1);

    expect(
      applyCommand(game.state, {
        playerId: 0,
        type: "build",
        builderIds: [builder.id],
        buildingKind: "extractor",
        tileX: third.tileX,
        tileY: third.tileY
      }).ok
    ).toBe(true);

    const sites = game.state.entities.filter(
      (entity): entity is BuildingState => entity.category === "building" && entity.ownerId === 0 && entity.kind === "extractor"
    );
    expect(sites).toHaveLength(3);
    expect(builder.order.targetId).toBe(sites[2].id);
    expect(builder.jobQueue).toHaveLength(0);
  });

  it("abandons the active job and the whole queue when the engineer is moved", () => {
    const game = match();
    const builder = unitsOf(game.state, 0, "builder")[0];
    const [first, second] = poolAnchors(game.state);

    applyCommand(game.state, {
      playerId: 0,
      type: "build",
      builderIds: [builder.id],
      buildingKind: "extractor",
      tileX: first.tileX,
      tileY: first.tileY
    });
    applyCommand(game.state, {
      playerId: 0,
      type: "build",
      builderIds: [builder.id],
      buildingKind: "extractor",
      tileX: second.tileX,
      tileY: second.tileY,
      queue: true
    });
    expect(builder.jobQueue).toHaveLength(1);

    applyCommand(game.state, { playerId: 0, type: "move", unitIds: [builder.id], x: 900, y: 900 });
    expect(builder.order.mode).toBe("move");
    expect(builder.order.targetId).toBeNull();
    expect(builder.jobQueue).toHaveLength(0);
  });

  it("queues repair behind active construction", () => {
    const game = match();
    const builder = unitsOf(game.state, 0, "builder")[0];
    const anchor = poolAnchor(game.state);
    const center = commandCenterOf(game.state, 0);
    center.hp = center.maxHp - 120;

    applyCommand(game.state, {
      playerId: 0,
      type: "build",
      builderIds: [builder.id],
      buildingKind: "extractor",
      tileX: anchor.tileX,
      tileY: anchor.tileY
    });
    const site = game.state.entities.find(
      (entity): entity is BuildingState => entity.category === "building" && entity.ownerId === 0 && entity.kind === "extractor"
    )!;

    const queued = applyCommand(game.state, {
      playerId: 0,
      type: "repair",
      builderIds: [builder.id],
      targetId: center.id,
      queue: true
    });
    expect(queued.ok).toBe(true);
    expect(builder.order.targetId).toBe(site.id);
    expect(builder.jobQueue).toEqual([{ type: "repair", targetId: center.id }]);

    site.built = true;
    site.buildProgress = 1;
    site.hp = site.maxHp;
    for (let tick = 0; tick < 3; tick += 1) stepMatch(game);

    expect(builder.order.mode).toBe("repair");
    expect(builder.order.targetId).toBe(center.id);
    expect(builder.jobQueue).toHaveLength(0);
  });

  it("refuses extractors off a resource pool", () => {
    const game = match();
    const builder = unitsOf(game.state, 0, "builder")[0];
    const result = applyCommand(game.state, {
      playerId: 0,
      type: "build",
      builderIds: [builder.id],
      buildingKind: "extractor",
      tileX: 4,
      tileY: 4
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/resource pool/i);
  });

  it("refuses structures on a resource pool and on occupied ground", () => {
    const game = match();
    const builder = unitsOf(game.state, 0, "builder")[0];
    const anchor = poolAnchor(game.state);

    const onPool = applyCommand(game.state, {
      playerId: 0,
      type: "build",
      builderIds: [builder.id],
      buildingKind: "fabricator",
      tileX: anchor.tileX,
      tileY: anchor.tileY
    });
    expect(onPool.ok).toBe(false);

    const center = commandCenterOf(game.state, 0);
    const centerTile = {
      tileX: Math.floor(center.x / game.state.map.tileSize) - Math.floor(center.footprint.w / 2),
      tileY: Math.floor(center.y / game.state.map.tileSize) - Math.floor(center.footprint.h / 2)
    };
    const overlapping = applyCommand(game.state, {
      playerId: 0,
      type: "build",
      builderIds: [builder.id],
      buildingKind: "fabricator",
      tileX: centerTile.tileX,
      tileY: centerTile.tileY
    });
    expect(overlapping.ok).toBe(false);
    if (!overlapping.ok) expect(overlapping.error).toMatch(/overlaps/i);
  });

  it("rejects production from a structure that is still being built", () => {
    const game = match();
    const builder = unitsOf(game.state, 0, "builder")[0];
    const anchor = poolAnchor(game.state);
    const build = applyCommand(game.state, {
      playerId: 0,
      type: "build",
      builderIds: [builder.id],
      buildingKind: "extractor",
      tileX: anchor.tileX,
      tileY: anchor.tileY
    });
    expect(build.ok).toBe(true);
    const extractor = game.state.entities.find(
      (entity): entity is BuildingState => entity.category === "building" && entity.kind === "extractor"
    )!;
    const result = applyCommand(game.state, { playerId: 0, type: "produce", buildingId: extractor.id, unitKind: "builder" });
    expect(result.ok).toBe(false);
  });
});

describe("turret upgrade tree", () => {
  function builtTurret(game: ReturnType<typeof createMatch>): BuildingState {
    const turret = createBuildingEntity(game.state, 0, "turret", 24, 24);
    turret.built = true;
    turret.buildProgress = 1;
    turret.hp = turret.maxHp;
    game.state.entities.push(turret);
    return turret;
  }

  it("opens Gun 2, Artillery and Fire from the base, and Gun 3 only after Gun 2", () => {
    const game = match();
    const turret = builtTurret(game);

    expect(validateCommand(game.state, { playerId: 0, type: "upgrade", buildingId: turret.id, targetLevel: 2 })).toBeNull();
    expect(validateCommand(game.state, { playerId: 0, type: "upgrade", buildingId: turret.id, targetLevel: 4 })).toBeNull();
    expect(validateCommand(game.state, { playerId: 0, type: "upgrade", buildingId: turret.id, targetLevel: 5 })).toBeNull();
    // Gun 3 hangs off Gun 2, not the base mount.
    expect(validateCommand(game.state, { playerId: 0, type: "upgrade", buildingId: turret.id, targetLevel: 3 })).toMatch(
      /prerequisite/i
    );

    // Install Gun 2, then confirm Gun 3 unlocks while the side grades close.
    expect(
      applyCommand(game.state, { playerId: 0, type: "upgrade", buildingId: turret.id, targetLevel: 2 }).ok
    ).toBe(true);
    for (let tick = 0; tick < SIM_HZ * 18; tick += 1) stepMatch(game);
    expect(turret.level).toBe(2);
    expect(
      validateCommand(game.state, { playerId: 0, type: "upgrade", buildingId: turret.id, targetLevel: 3 })
    ).toBeNull();
    expect(validateCommand(game.state, { playerId: 0, type: "upgrade", buildingId: turret.id, targetLevel: 4 })).toMatch(
      /prerequisite/i
    );
  });

  it("changes the weapon profile for each mount", () => {
    const game = match();
    const turret = builtTurret(game);
    const base = buildingLevel("turret", 1).weapon!;
    expect(base.cooldown).toBe(0.5);

    applyCommand(game.state, { playerId: 0, type: "upgrade", buildingId: turret.id, targetLevel: 2 });
    for (let tick = 0; tick < SIM_HZ * 18; tick += 1) stepMatch(game);
    const gun2 = buildingLevel("turret", turret.level).weapon!;
    // Two barrels firing alternately: double the base rate at base damage.
    expect(gun2.cooldown).toBeCloseTo(base.cooldown / 2, 5);
    expect(gun2.range).toBeGreaterThan(base.range);

    applyCommand(game.state, { playerId: 0, type: "upgrade", buildingId: turret.id, targetLevel: 3 });
    for (let tick = 0; tick < SIM_HZ * 28; tick += 1) stepMatch(game);
    const gun3 = buildingLevel("turret", turret.level).weapon!;
    expect(gun3.range).toBeGreaterThan(gun2.range);

    const artilleryGame = match();
    const arty = builtTurret(artilleryGame);
    applyCommand(artilleryGame.state, { playerId: 0, type: "upgrade", buildingId: arty.id, targetLevel: 4 });
    for (let tick = 0; tick < SIM_HZ * 32; tick += 1) stepMatch(artilleryGame);
    const artillery = buildingLevel("turret", arty.level).weapon!;
    expect(artillery.cooldown).toBeGreaterThan(base.cooldown);
    expect(artillery.range).toBeGreaterThan(gun3.range);
    expect(artillery.damage).toBeGreaterThan(base.damage * 3);
    expect(artillery.splashRadius).toBeGreaterThan(0);

    const fireGame = match();
    const flame = builtTurret(fireGame);
    applyCommand(fireGame.state, { playerId: 0, type: "upgrade", buildingId: flame.id, targetLevel: 5 });
    for (let tick = 0; tick < SIM_HZ * 24; tick += 1) stepMatch(fireGame);
    const fire = buildingLevel("turret", flame.level).weapon!;
    expect(fire.cooldown).toBeLessThan(base.cooldown);
    expect(fire.range).toBeLessThan(base.range);
    expect(fire.splashRadius).toBeGreaterThan(0);
  });

  it("charges the chosen upgrade and refunds it in full when cancelled", () => {
    const game = match();
    const turret = builtTurret(game);
    const player = game.state.players[0];
    const before = player.credits;
    const cost = buildingDefinition("turret").levels[3].upgradeCost!;

    expect(
      applyCommand(game.state, { playerId: 0, type: "upgrade", buildingId: turret.id, targetLevel: 4 }).ok
    ).toBe(true);
    expect(player.credits).toBe(before - cost);
    expect(turret.upgrade?.cost).toBe(cost);

    const cancel = applyCommand(game.state, { playerId: 0, type: "cancel-upgrade", buildingId: turret.id });
    expect(cancel.ok).toBe(true);
    expect(turret.upgrade).toBeNull();
    expect(player.credits).toBe(before);
    // Cancelling twice is a no-op, not a money printer.
    expect(applyCommand(game.state, { playerId: 0, type: "cancel-upgrade", buildingId: turret.id }).ok).toBe(false);
    expect(player.credits).toBe(before);
  });

  it("rejects a second upgrade while one is already running", () => {
    const game = match();
    const turret = builtTurret(game);
    applyCommand(game.state, { playerId: 0, type: "upgrade", buildingId: turret.id, targetLevel: 2 });
    expect(validateCommand(game.state, { playerId: 0, type: "upgrade", buildingId: turret.id, targetLevel: 4 })).toMatch(
      /already upgrading/i
    );
  });
});
