import { describe, expect, it } from "vitest";
import { createManualScenario, manualScenarioCamera, MANUAL_SCENARIOS } from "../../src/app/manualDemo";
import { stepMatch } from "../../src/game/match";

describe("field manual scenarios", () => {
  it("builds every scenario without touching the DOM and keeps it simulating", () => {
    for (const info of MANUAL_SCENARIOS) {
      const { match } = createManualScenario(info.id);
      const before = match.state.entities.length;
      expect(before).toBeGreaterThan(0);
      for (let tick = 0; tick < 90; tick += 1) stepMatch(match);
      expect(match.state.entities.length).toBeGreaterThan(0);
      expect(Number.isFinite(match.state.tick)).toBe(true);
    }
  });

  it("frames each demonstration tightly around its actors", () => {
    for (const info of MANUAL_SCENARIOS) {
      const { match } = createManualScenario(info.id);
      const frame = manualScenarioCamera(match, 1080, 1.5);
      expect(frame).not.toBeNull();
      expect(Number.isFinite(frame!.focus.x)).toBe(true);
      expect(Number.isFinite(frame!.focus.y)).toBe(true);
      expect(frame!.zoom).toBeGreaterThanOrEqual(1);
      expect(frame!.zoom).toBeLessThanOrEqual(3.6);
    }
  });

  it("shows real construction and repair progress", () => {
    const construction = createManualScenario("construction");
    const site = construction.match.state.entities.find(
      (entity) => entity.category === "building" && !entity.built
    );
    expect(site?.category).toBe("building");
    const before = site?.category === "building" ? site.buildProgress : 0;
    for (let tick = 0; tick < 120; tick += 1) stepMatch(construction.match);
    const after = site?.category === "building" ? site.buildProgress : 0;
    expect(after).toBeGreaterThan(before);

    const repair = createManualScenario("repair");
    const tank = repair.match.state.entities.find(
      (entity) => entity.category === "unit" && entity.kind === "heavy-tank" && entity.ownerId === 0
    );
    expect(tank?.category).toBe("unit");
    const hpBefore = tank?.hp ?? 0;
    for (let tick = 0; tick < 120; tick += 1) stepMatch(repair.match);
    expect(tank?.hp ?? 0).toBeGreaterThan(hpBefore);
  });
});
