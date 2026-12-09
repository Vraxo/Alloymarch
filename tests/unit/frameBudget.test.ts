import { describe, expect, it } from "vitest";
import { FrameBudget, downgrade } from "../../src/battle/quality";

/**
 * Frame-time cover.
 *
 * The fog bank is repainted on the CPU every frame. On a machine that cannot
 * hold its budget that cost is taken straight out of the simulation, so the
 * scene has to be able to give it back. These tests pin the watcher's contract,
 * including that it can fire more than once: tiers are a one-way ladder, but
 * render pressure comes and goes.
 */

describe("frame budget watcher", () => {
  it("does not fire before it has a full window of samples", () => {
    const watch = new FrameBudget(20, 10);
    for (let index = 0; index < 9; index += 1) expect(watch.push(60)).toBe(false);
    // The tenth sample completes the window and the average is far over budget.
    expect(watch.push(60)).toBe(true);
  });

  it("stays quiet while frames are inside the budget", () => {
    const watch = new FrameBudget(20, 5);
    for (let index = 0; index < 50; index += 1) expect(watch.push(12)).toBe(false);
  });

  it("fires only once when it is a one-shot watcher, like the quality ladder", () => {
    // Tiers only ever step down, so a second report would be meaningless.
    const watch = new FrameBudget(20, 4, 1);
    const results: boolean[] = [];
    for (let index = 0; index < 40; index += 1) results.push(watch.push(80));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(downgrade("low")).toBeUndefined();
  });

  it("keeps reporting when it is allowed to repeat, like the fog watcher", () => {
    // Render pressure comes and goes: a machine can be fine, then get busy, and
    // the fog has to be able to slow down again each time.
    const watch = new FrameBudget(20, 4, Number.POSITIVE_INFINITY);
    let fired = 0;
    for (let index = 0; index < 40; index += 1) if (watch.push(80)) fired += 1;
    expect(fired).toBeGreaterThan(3);
  });

  it("measures the average of a window, not the last frame", () => {
    // Ten good frames then one bad one: the window closes on a healthy average
    // of ~12ms, so a single stutter never triggers a downgrade.
    const watch = new FrameBudget(20, 5);
    for (let index = 0; index < 4; index += 1) expect(watch.push(8)).toBe(false);
    expect(watch.push(10)).toBe(false);
    for (let index = 0; index < 5; index += 1) expect(watch.push(8)).toBe(false);

    // Sustained load is what fires it.
    const slow = new FrameBudget(20, 5);
    expect(slow.push(50)).toBe(false);
    for (let index = 0; index < 3; index += 1) expect(slow.push(50)).toBe(false);
    expect(slow.push(50)).toBe(true);
  });
});
