import { describe, expect, it } from "vitest";
import { buildingLevel } from "../../src/content/buildings";

describe("flame turret", () => {
  it("fires a fast flame jet, not a shell barrage", () => {
    const fire = buildingLevel("turret", 5).weapon!;
    expect(fire.projectile).toBe("flame");
    // Continuous stream: a very short cooldown with a fast, short-lived jet.
    expect(fire.cooldown).toBeLessThanOrEqual(0.1);
    expect(fire.projectileSpeed).toBeGreaterThan(300);
    expect(fire.splashRadius).toBeGreaterThan(0);
    // Short reach is the trade-off for the stream.
    expect(fire.range).toBeLessThan(buildingLevel("turret", 1).weapon!.range);
  });

  it("still resolves through the ordinary splash pipeline", () => {
    const fire = buildingLevel("turret", 5).weapon!;
    expect(fire.damageType).toBe("cannon");
    expect(fire.targets).toBe("ground");
  });
});
