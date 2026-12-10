import { describe, expect, it } from "vitest";
import { FrameCapture, summarise, type FrameSample } from "../../src/perf/frameCapture";

/**
 * Frame-capture statistics.
 *
 * The capture cannot assert on a real machine's frame time — that is the whole
 * point of it being informational. What it *can* be held to is arithmetic: the
 * percentiles, the budget accounting, the drop counting and the phase split.
 * A capture that under-reports dropped frames is worse than no capture.
 */

function sample(start: number, ms: number, sinceLast: number, phase = "p"): FrameSample {
  return { start, ms, sinceLast, phase };
}

describe("frame capture statistics", () => {
  it("summarises an even run", () => {
    // 100 frames of 8 ms work, each 16.7 ms after the last: comfortably inside
    // a 60 Hz budget with nothing dropped.
    const samples = Array.from({ length: 100 }, (_, index) => sample(index * 16.7, 8, index === 0 ? 0 : 16.7));
    const stats = summarise(samples, "steady", 16.7, 16.7);
    expect(stats.frames).toBe(100);
    expect(stats.meanMs).toBe(8);
    expect(stats.p50Ms).toBe(8);
    expect(stats.p99Ms).toBe(8);
    expect(stats.maxMs).toBe(8);
    expect(stats.overBudget).toBe(0);
    expect(stats.dropped).toBe(0);
    expect(stats.fps).toBeCloseTo(59.9, 0);
  });

  it("counts frames over budget and frames that missed vsync", () => {
    // Nineteen frames at 10 ms and one at 30 ms, with the slow one arriving a
    // full 33 ms after the previous frame: one over budget, one drop.
    const samples = Array.from({ length: 19 }, () => sample(0, 10, 16.7));
    samples.push(sample(0, 30, 33));
    const stats = summarise(samples, "spike", 16.7, 16.7);
    expect(stats.overBudget).toBe(1);
    expect(stats.overBudgetPct).toBe(5);
    expect(stats.dropped).toBe(1);
    expect(stats.maxMs).toBe(30);
    // One drop out of twenty intervals. `summarise` trusts the samples it is
    // handed; whether the first frame of a phase *has* an interval is decided
    // by the capture, which is covered below.
    expect(stats.droppedPct).toBe(5);
  });

  it("uses nearest-rank percentiles rather than interpolating", () => {
    const values = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const samples = values.map((value) => sample(0, value, 16.7));
    const stats = summarise(samples, "ramp", 100, 16.7);
    expect(stats.p50Ms).toBe(5);
    expect(stats.p95Ms).toBe(10);
    expect(stats.p99Ms).toBe(10);
    expect(stats.meanMs).toBe(5.5);
  });

  it("treats an empty phase as zero rather than NaN", () => {
    const stats = summarise([], "empty", 16.7, 16.7);
    expect(stats.frames).toBe(0);
    expect(stats.meanMs).toBe(0);
    expect(stats.fps).toBe(0);
    expect(stats.overBudgetPct).toBe(0);
    expect(Number.isNaN(stats.p99Ms)).toBe(false);
  });
});

describe("frame capture session", () => {
  it("splits samples by phase and keeps the order they ran in", () => {
    const capture = new FrameCapture("idle", 16.7, 16.7);
    for (let index = 0; index < 5; index += 1) capture.measure(() => {});
    capture.setPhase("action");
    for (let index = 0; index < 3; index += 1) capture.measure(() => {});
    const report = capture.report();
    expect(report.phases.map((phase) => phase.phase)).toEqual(["idle", "action"]);
    expect(report.phases[0].frames).toBe(5);
    expect(report.phases[1].frames).toBe(3);
    expect(report.total.frames).toBe(8);
  });

  it("ignores a phase change to the phase already running", () => {
    const capture = new FrameCapture("idle");
    capture.measure(() => {});
    capture.setPhase("idle");
    capture.measure(() => {});
    expect(capture.report().phases).toHaveLength(1);
  });

  it("records the work it is given, including work that throws", () => {
    const capture = new FrameCapture("p");
    const sample = capture.measure(() => {
      const until = performance.now() + 2;
      while (performance.now() < until) {
        // burn two milliseconds
      }
    });
    expect(sample.ms).toBeGreaterThanOrEqual(1.5);
    expect(() =>
      capture.measure(() => {
        throw new Error("boom");
      })
    ).toThrow("boom");
  });

  it("does not charge a new phase with the gap left by the old one", () => {
    // Phase setup is expensive — the action phase spawns two hundred units — so
    // the first frame after a switch can arrive long after the last frame of the
    // previous phase. Counting that gap as a drop would blame the new phase for
    // work the old one's switch did.
    const capture = new FrameCapture("idle");
    capture.endFrame(0, 8);
    capture.endFrame(16.7, 24.7);
    capture.setPhase("action");
    capture.endFrame(900, 908); // 883 ms later: setup, not a slow frame
    const action = capture.report().phases.find((phase) => phase.phase === "action");
    expect(action?.frames).toBe(1);
    expect(action?.dropped).toBe(0);
    expect(action?.maxIntervalMs).toBe(0);
  });

  it("reports pressure only once a full window says so", () => {
    const capture = new FrameCapture("p");
    // Under a 30 ms average the scene should shed work; the watcher waits for a
    // full 120-frame window, and so does the capture.
    for (let index = 0; index < 119; index += 1) capture.endFrame(index * 40, index * 40 + 5);
    expect(capture.wouldHaveTriggeredPressure()).toBe(false);
    capture.endFrame(119 * 40, 119 * 40 + 5);
    expect(capture.wouldHaveTriggeredPressure()).toBe(true);
  });

  it("says so when nothing was captured", () => {
    const report = new FrameCapture("p").report();
    expect(report.notes).toContain("No frames were captured.");
  });

  it("warns when a phase is losing more than a tenth of its frames", () => {
    const capture = new FrameCapture("p", 16.7, 16.7);
    for (let index = 0; index < 20; index += 1) {
      // Every frame arrives 40 ms late: a 2.4x refresh interval, so all dropped.
      capture.endFrame(index * 40, index * 40 + 5);
    }
    expect(capture.report().notes).toContain("More than a tenth of the frames in at least one phase missed vsync.");
  });

  it("renders a table with one row per phase", () => {
    const capture = new FrameCapture("a");
    capture.measure(() => {});
    capture.setPhase("b");
    capture.measure(() => {});
    const table = FrameCapture.table(capture.report());
    expect(table).toHaveLength(2);
    expect(Object.keys(table[0])).toContain("p99 ms");
    expect(table.map((row) => row.phase)).toEqual(["a", "b"]);
  });
});
