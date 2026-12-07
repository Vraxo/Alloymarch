import { describe, expect, it } from "vitest";
import { MANUAL_SCENARIOS, createManualScenario } from "../../src/app/manualDemo";
import { createView, applySnapshot } from "../../src/battle/viewState";
import { createSnapshot } from "../../src/game/snapshot";
import { VISIBLE } from "../../src/game/visibility";
import type { BuildingState } from "../../src/game/types";

describe("field manual demonstrations", () => {
  it("keeps every loop short enough to re-watch", () => {
    for (const scenario of MANUAL_SCENARIOS) {
      expect(scenario.loop).toBeGreaterThanOrEqual(12);
      expect(scenario.loop).toBeLessThanOrEqual(30);
    }
    // Online play is a rules summary, not a battle: it should not outlast the
    // demonstrations that actually teach something.
    const online = MANUAL_SCENARIOS.find((entry) => entry.id === "online")!;
    const air = MANUAL_SCENARIOS.find((entry) => entry.id === "air")!;
    expect(online.loop).toBeLessThan(air.loop);
  });

  it("shows an extractor under construction on a resource pool", () => {
    const { match } = createManualScenario("economy");
    const extractors = match.state.entities.filter(
      (entity): entity is BuildingState => entity.category === "building" && entity.kind === "extractor"
    );
    const site = extractors.find((entity) => !entity.built);
    expect(site).toBeTruthy();
    // It is a real, charged site with an engineer walking to it.
    expect(site!.buildProgress).toBeLessThan(1);
    const engineers = match.state.entities.filter(
      (entity) => entity.category === "unit" && entity.order.mode === "build" && entity.order.targetId === site!.id
    );
    expect(engineers.length).toBeGreaterThan(0);
  });

  it("puts anti-air defences into the air demonstration", () => {
    const { match } = createManualScenario("air");
    const aa = match.state.entities.filter(
      (entity) => entity.category === "building" && entity.kind === "aa-turret"
    );
    expect(aa.length).toBeGreaterThanOrEqual(2);
    const aircraft = match.state.entities.filter(
      (entity) => entity.category === "unit" && /gunship|interceptor|bomber/.test(entity.kind)
    );
    expect(aircraft.length).toBeGreaterThanOrEqual(4);
  });

  it("actually produces fog in the fog demonstration", () => {
    const { match } = createManualScenario("fog");
    const view = createView(match.state.map, 0, 0);
    applySnapshot(view, createSnapshot(match.state, 0, []), []);
    let hidden = 0;
    for (let index = 0; index < view.visible.length; index += 1) {
      if (view.visible[index] !== VISIBLE) hidden += 1;
    }
    // Most of the field must be dark, and the camera must be pulled back far
    // enough to see the fog bank rather than a single clear pocket.
    expect(hidden / view.visible.length).toBeGreaterThan(0.55);
    expect(view.explored.some((value) => value === 1)).toBe(true);
    // Only friendly units provide vision; the enemy group is out in the dark.
    const enemyVisible = [...view.entities.values()].filter(
      (entity) => entity.team === 1 && view.visible[Math.floor(entity.y / view.map.tileSize) * view.map.width + Math.floor(entity.x / view.map.tileSize)] === VISIBLE
    );
    expect(enemyVisible.length).toBeLessThan(3);
  });
});
