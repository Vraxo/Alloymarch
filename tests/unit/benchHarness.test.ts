import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildArmy, fullSweepBot, loadedMatch, openTiles, skirmish, tileCentre } from "../../bench/fixtures";
import { createBot, thinkAndEnqueue } from "../../src/game/ai";
import { isPassableTile, worldToTile } from "../../src/game/map";

/**
 * Benchmarks are not tests, but they are only useful if they measure what they
 * claim. Nothing here times anything — a wall-clock assertion in CI is a flaky
 * test in disguise. These pin the properties that make the numbers meaningful:
 * the fixtures have the size the suite documents, and the AI benchmark really
 * does force the think gate open instead of measuring the throttle.
 */

const BENCH_DIR = resolve(__dirname, "../../bench");

describe("benchmark harness", () => {
  it("keeps every suite out of the test run and in the bench run", () => {
    const suites = readdirSync(BENCH_DIR).filter((name) => name.endsWith(".bench.ts"));
    expect(suites.sort()).toEqual(["scene.bench.ts", "sim.bench.ts"]);
  });

  it("typechecks bench/ as part of the project", () => {
    // A benchmark that stops compiling must fail `npm run check`, exactly like a
    // test. That only holds while `bench` is in the compiler's include list.
    const tsconfig = readFileSync(resolve(__dirname, "../../tsconfig.json"), "utf8");
    expect(tsconfig).toMatch(/"include"\s*:\s*\[[^\]]*"bench"/);
  });

  it("offers the benchmark scripts without gating check on them", () => {
    const scripts = JSON.parse(readFileSync(resolve(__dirname, "../../package.json"), "utf8")).scripts;
    expect(scripts.bench).toContain("vitest bench");
    expect(scripts["bench:json"]).toContain("bench-results/bench.json");
    // Informational, not a gate: `check` must stay free of wall-clock numbers.
    expect(scripts.check).not.toContain("bench");
  });

  it("builds a skirmish fixture in the state the suite describes", () => {
    // The rows claim "a real state produced by two AI commanders". Ten minutes
    // of play is a small war in this build: around twenty entities, with both
    // commanders alive and building.
    const match = skirmish(600);
    expect(match.state.time).toBeCloseTo(600, 0);
    expect(match.state.phase).toBe("playing");
    expect(match.state.entities.length).toBeGreaterThan(10);
    expect(match.state.entities.length).toBeLessThan(80);
    expect(match.state.players.every((player) => player.alive)).toBe(true);
    expect(match.state.entities.some((entity) => entity.category === "unit")).toBe(true);
    expect(match.state.entities.some((entity) => entity.category === "building")).toBe(true);
  });

  it("sizes the synthetic scaling fixture exactly as labelled", () => {
    const match = loadedMatch(300);
    const units = match.state.entities.filter((entity) => entity.category === "unit").length;
    // "skirmish + 300 idle units": the skirmish's own units are still there too.
    expect(units).toBeGreaterThanOrEqual(300);
    expect(units).toBeLessThan(340);
  });

  it("spawns only on passable ground", () => {
    // Against the game's own definition rather than a hardcoded list: pools are
    // passable (units drive over them), rock/water/lava are not. Spelling the
    // terrain codes out here once got them wrong.
    const match = skirmish(60);
    buildArmy(match, 100);
    for (const entity of match.state.entities) {
      if (entity.category !== "unit") continue;
      const tile = worldToTile(match.state.map, entity.x, entity.y);
      expect(isPassableTile(match.state.map, tile.x, tile.y)).toBe(true);
    }
  });

  it("clears enough open ground to place an army", () => {
    const match = skirmish(60);
    const tiles = openTiles(match.state.map, 1);
    // The fixtures index into this list with a fixed stride; it must be large
    // enough that a few hundred units spread out instead of stacking.
    expect(tiles.length).toBeGreaterThan(500);
    expect(tileCentre({ x: 3, y: 4 })).toEqual({ x: 3.5 * 64, y: 4.5 * 64 });
  });

  it("forces the think gate open, because the gate is otherwise most of the sample", () => {
    // 180 s is enough for a commander to have units and a base to decide about;
    // the fixture cost of a longer one is not worth it here.
    const match = skirmish(180);
    const forced = fullSweepBot("normal");
    expect(forced.nextThinkAt).toBe(0);

    // Same state, same commander: a throttled bot does no work, a forced one
    // does. If this ever stops being true, the AI rows measure nothing.
    const throttled = createBot(0, "normal");
    throttled.nextThinkAt = match.state.time + 10;
    const commandsWhenThrottled = thinkAndEnqueue(match.state, throttled);
    match.state.commandQueue.length = 0;

    forced.nextThinkAt = 0;
    const commandsWhenForced = thinkAndEnqueue(match.state, forced);
    match.state.commandQueue.length = 0;

    expect(commandsWhenThrottled).toBe(0);
    expect(commandsWhenForced).toBeGreaterThan(0);
  });

  it("builds an army with units that can be drawn", () => {
    const match = skirmish(60);
    buildArmy(match, 26);
    const kinds = new Set(
      match.state.entities.filter((entity) => entity.category === "unit").map((entity) => entity.kind)
    );
    // The roster spans the model suite too; a mix of one kind would hide a
    // regression in any single model builder.
    expect(kinds.size).toBeGreaterThan(4);
  });
});
