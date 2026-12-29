import { describe, expect, it } from "vitest";
import { StepClock, type StepClockOptions } from "../../src/engine/stepClock";

/**
 * The fixed-step banking policy every host runs on.
 *
 * Three hosts used to carry their own copy of this arithmetic, which is how a
 * paused game, a tab restore and a slow phone each ended up handled slightly
 * differently in each place. The clock is pure — no scheduler, no platform
 * clock — so the whole policy can be exercised without a browser.
 */

const TICK = 1 / 30;

function clock(overrides: Partial<StepClockOptions> = {}) {
  return new StepClock({ stepSeconds: TICK, ...overrides });
}

describe("StepClock.tick", () => {
  it("reports no elapsed time on the first frame", () => {
    const c = clock();
    expect(c.tick(1000)).toBe(0);
    expect(c.tick(1000 + 40)).toBeCloseTo(0.04, 10);
  });

  it("caps a huge delta, which is what a restored tab reports", () => {
    const c = clock({ maxFrameSeconds: 0.05 });
    c.tick(0);
    expect(c.tick(45_000)).toBe(0.05);
  });

  it("treats a clock that ran backwards as no time passed", () => {
    const c = clock({ maxFrameSeconds: 0.08 });
    c.tick(10_000);
    expect(c.tick(4_000)).toBe(0);
    // ...and re-anchors to the clock it was given, so the next frame is measured
    // from 4 000 ms rather than from a timestamp that no longer exists.
    expect(c.tick(10_000)).toBe(0.08);
    expect(c.tick(10_000 + TICK * 1000)).toBeCloseTo(TICK, 10);
  });

  it("does not bank time: a paused host can keep sampling frames", () => {
    const c = clock({ maxFrameSeconds: 0.08 });
    c.tick(0);
    c.tick(1000);
    expect(c.backlogSteps).toBe(0);
  });

  it("re-anchors without emitting a delta, for the resume path", () => {
    const c = clock({ maxFrameSeconds: 0.08 });
    c.tick(0);
    c.anchor(5000);
    expect(c.tick(5016)).toBeCloseTo(0.016, 6);
  });
});

describe("StepClock.drain", () => {
  it("hands out whole steps and keeps the remainder", () => {
    const c = clock({ maxStepsPerFrame: 4 });
    c.add(TICK * 2.5);
    expect(c.backlogSteps).toBe(2);
    expect(c.drain()).toBe(2);
    expect(c.backlogSteps).toBe(0);
    expect(c.remainder).toBeCloseTo(TICK * 0.5, 10);
  });

  it("never runs more than the per-frame budget", () => {
    const c = clock({ maxStepsPerFrame: 2, maxBacklogSteps: 100 });
    c.add(TICK * 40);
    expect(c.drain()).toBe(2);
    expect(c.drain()).toBe(2);
  });

  it("lets a caller override the budget for one frame, which is how the quality tier caps catch-up", () => {
    const c = clock({ maxStepsPerFrame: 2 });
    c.add(TICK * 10);
    expect(c.drain(4)).toBe(4);
  });

  it("ignores non-positive elapsed time", () => {
    const c = clock();
    c.add(0);
    c.add(-1);
    c.add(Number.NaN);
    expect(c.drain()).toBe(0);
  });

  it("discards debt above the backlog ceiling instead of deferring it", () => {
    const c = clock({ maxStepsPerFrame: 4, maxBacklogSteps: 3 });
    // An entire second of real time, but only three steps may be owed at once.
    c.add(1);
    expect(c.backlogSteps).toBe(3);
    expect(c.drain()).toBe(3);
  });

  it("trims the leftover debt after a frame when asked to", () => {
    const c = clock({ maxStepsPerFrame: 4, backlogAfterDrain: 2 });
    c.add(TICK * 30);
    expect(c.drain()).toBe(4);
    expect(c.backlogSteps).toBe(2);
  });

  it("accumulates across frames the way a real loop does", () => {
    const c = clock({ maxStepsPerFrame: 4 });
    let steps = 0;
    // Sixty frames at 60 Hz over a 30 Hz simulation: exactly half of them owe a
    // step, and the total is one second of match time.
    for (let frame = 0; frame < 60; frame += 1) {
      c.add(1 / 60);
      steps += c.drain();
    }
    expect(steps).toBe(30);
    expect(c.totalSteps).toBe(30);
  });

  it("forgets the bank on reset, e.g. when a demonstration restarts", () => {
    const c = clock();
    c.add(TICK * 3);
    c.reset();
    expect(c.backlogSteps).toBe(0);
    expect(c.drain()).toBe(0);
  });
});

describe("StepClock construction", () => {
  it("refuses a zero or negative step", () => {
    expect(() => new StepClock({ stepSeconds: 0 })).toThrow();
    expect(() => new StepClock({ stepSeconds: -1 })).toThrow();
  });
});
