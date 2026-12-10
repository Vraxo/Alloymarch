/**
 * Frame capture.
 *
 * The Node benchmark suites measure CPU work with no GPU in sight, which leaves
 * the one number a player actually feels unmeasured: how long a frame takes.
 * This is the browser side of that. It records per-frame wall-clock times while
 * a real match runs, splits them by named phase, and reports a distribution.
 *
 * It is deliberately dumb about *where* the time goes — a browser cannot give an
 * honest CPU/GPU split without timer queries, and three.js does not ask for
 * them. What it reports instead is what the player experiences: how many frames
 * missed the refresh interval, how long the worst ones were, and whether the
 * frame budget watcher fired.
 *
 * Informational, like the benchmarks: nothing here fails anything. Absolute
 * numbers are machine- and browser-specific, so compare runs on the same
 * machine, browser and window size.
 */

/** What a capture is attached to: a battle loop that draws frames. */
export interface FrameCaptureHost {
  /** Repaint the current scene once, synchronously. */
  drawFrame(): void;
}

/** What a host measures and hands over: when a frame began and how long it took. */
export interface FrameTick {
  /** `performance.now()` when the frame's work began. */
  start: number;
  /** Wall-clock duration of the frame's work, in ms. */
  ms: number;
}

export interface FrameSample extends FrameTick {
  /** Milliseconds since the previous sample started — the pacing interval. */
  sinceLast: number;
  phase: string;
}

export interface PhaseStats {
  phase: string;
  frames: number;
  seconds: number;
  /** Frame work: average, p50, p95, p99, worst. */
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  /** Frame pacing: mean interval between frames, and the interval's worst case. */
  meanIntervalMs: number;
  maxIntervalMs: number;
  /** Effective frames per second over the phase. */
  fps: number;
  /** Frames whose work exceeded the target budget. */
  overBudget: number;
  overBudgetPct: number;
  /** Frames whose interval exceeded 1.5x the display's refresh interval. */
  dropped: number;
  droppedPct: number;
}

export interface CaptureReport {
  startedAt: string;
  durationSeconds: number;
  /** The budget the capture was told to expect, in ms. */
  budgetMs: number;
  /** Display refresh interval assumed for drop counting, in ms. */
  refreshMs: number;
  total: PhaseStats;
  phases: PhaseStats[];
  /** Notes the harness wants a human to read with the numbers. */
  notes: string[];
}

export const DEFAULT_BUDGET_MS = 16.7;
export const DEFAULT_REFRESH_MS = 16.7;

/**
 * A frame is "dropped" when the gap to the previous frame is this much longer
 * than a refresh interval. One missed vsync is a 2x gap; 1.5x is the standard
 * allowance for jitter without calling a normal frame a drop.
 */
const DROP_FACTOR = 1.5;

function percentile(sorted: number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index];
}

function round(value: number, places = 2): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

/** Aggregate raw samples into the numbers a report shows. */
export function summarise(samples: FrameSample[], phase: string, budgetMs: number, refreshMs: number): PhaseStats {
  const durations = samples.map((sample) => sample.ms).sort((a, b) => a - b);
  const intervals = samples.filter((sample) => sample.sinceLast > 0).map((sample) => sample.sinceLast);
  const totalMs = durations.reduce((sum, value) => sum + value, 0);
  const totalInterval = intervals.reduce((sum, value) => sum + value, 0);
  const overBudget = samples.filter((sample) => sample.ms > budgetMs).length;
  const dropped = intervals.filter((value) => value > refreshMs * DROP_FACTOR).length;
  const frames = samples.length;
  return {
    phase,
    frames,
    seconds: round(totalInterval / 1000, 2),
    meanMs: round(frames === 0 ? 0 : totalMs / frames),
    p50Ms: round(percentile(durations, 0.5)),
    p95Ms: round(percentile(durations, 0.95)),
    p99Ms: round(percentile(durations, 0.99)),
    maxMs: round(durations.length === 0 ? 0 : durations[durations.length - 1]),
    meanIntervalMs: round(intervals.length === 0 ? 0 : totalInterval / intervals.length),
    maxIntervalMs: round(intervals.length === 0 ? 0 : Math.max(...intervals)),
    fps: round(totalInterval === 0 ? 0 : (intervals.length / totalInterval) * 1000, 1),
    overBudget,
    overBudgetPct: round(frames === 0 ? 0 : (overBudget / frames) * 100, 1),
    dropped,
    droppedPct: round(intervals.length === 0 ? 0 : (dropped / intervals.length) * 100, 1)
  };
}

/**
 * Collects frames and turns them into a report.
 *
 * Mirrors `FrameBudget` in `src/battle/quality.ts`: a rolling window decides
 * whether the machine is struggling. Captures use the same 30 ms budget and the
 * same window length, so "the watcher would have fired here" and "the capture
 * reports misses here" mean the same thing.
 */
export class FrameCapture {
  private samples: FrameSample[] = [];
  private phase: string;
  private readonly captureStart = performance.now();
  private lastStart = 0;
  /** The phase the previous sample belonged to, so a phase change can reset pacing. */
  private lastSamplePhase: string | null = null;
  private readonly notes: string[] = [];

  constructor(
    phase = "capture",
    private readonly budgetMs = DEFAULT_BUDGET_MS,
    private readonly refreshMs = DEFAULT_REFRESH_MS
  ) {
    this.phase = phase;
  }

  /** Open a new phase; the previous one keeps its own samples. */
  setPhase(phase: string): void {
    if (phase === this.phase) return;
    this.phase = phase;
  }

  get currentPhase(): string {
    return this.phase;
  }

  get frameCount(): number {
    return this.samples.length;
  }

  note(text: string): void {
    if (!this.notes.includes(text)) this.notes.push(text);
  }

  /**
   * Time one frame of work.
   *
   * The caller owns the loop: `start` is taken before the work and `end` after
   * it, so a capture can wrap any draw sequence rather than requiring the
   * battle loop to be rewritten around it.
   */
  beginFrame(now = performance.now()): number {
    return now;
  }

  /**
   * Record one frame the host already timed.
   *
   * The capture, not the host, decides the pacing interval and the phase: a
   * caller that forgets to fill them in cannot corrupt the report, and there is
   * one place where "same phase" is defined.
   */
  record(tick: FrameTick): FrameSample {
    // A phase change usually follows expensive setup — spawning an army, moving
    // the camera — so the first frame of a new phase would otherwise be charged
    // with the whole gap since the last frame of the old one, and counted as a
    // dropped frame in a phase that had not started yet. Only frames inside the
    // same phase are paced against each other.
    const samePhase = this.lastSamplePhase === this.phase;
    const sinceLast = this.lastStart === 0 || !samePhase ? 0 : tick.start - this.lastStart;
    this.lastStart = tick.start;
    this.lastSamplePhase = this.phase;
    const sample: FrameSample = {
      start: tick.start,
      ms: Math.max(0, tick.ms),
      sinceLast,
      phase: this.phase
    };
    this.samples.push(sample);
    return sample;
  }

  endFrame(start: number, now = performance.now()): FrameSample {
    return this.record({ start, ms: now - start });
  }

  /** Convenience wrapper around `beginFrame`/`endFrame`. */
  measure(work: () => void): FrameSample {
    const start = this.beginFrame();
    work();
    return this.endFrame(start);
  }

  /** Whether the rolling window would have told the scene to shed work by now. */
  wouldHaveTriggeredPressure(): boolean {
    // Same shape as FrameBudget: a full window of intervals averaging over 30 ms.
    const window = this.samples.slice(-120);
    if (window.length < 120) return false;
    const total = window.reduce((sum, sample) => sum + sample.sinceLast, 0);
    return total / window.length > 30;
  }

  report(): CaptureReport {
    const now = performance.now();
    const byPhase = new Map<string, FrameSample[]>();
    for (const sample of this.samples) {
      const list = byPhase.get(sample.phase) ?? [];
      list.push(sample);
      byPhase.set(sample.phase, list);
    }
    const phases = [...byPhase.entries()].map(([phase, list]) =>
      summarise(list, phase, this.budgetMs, this.refreshMs)
    );
    const notes = [...this.notes];
    if (this.wouldHaveTriggeredPressure()) {
      notes.push(
        "The frame-time watcher would have fired during this capture: it drops the fog repaint to a quarter rate."
      );
    }
    if (this.samples.length === 0) {
      notes.push("No frames were captured.");
    } else if (phases.some((phase) => phase.droppedPct > 10)) {
      notes.push("More than a tenth of the frames in at least one phase missed vsync.");
    }
    return {
      startedAt: new Date().toISOString(),
      durationSeconds: round((now - this.captureStart) / 1000, 2),
      budgetMs: this.budgetMs,
      refreshMs: this.refreshMs,
      total: summarise(this.samples, "all phases", this.budgetMs, this.refreshMs),
      phases,
      notes
    };
  }

  /** Flatten a report into the table shape a console can print. */
  static table(report: CaptureReport): Record<string, string | number>[] {
    return report.phases.map((phase) => ({
      phase: phase.phase,
      frames: phase.frames,
      seconds: phase.seconds,
      fps: phase.fps,
      "mean ms": phase.meanMs,
      "p95 ms": phase.p95Ms,
      "p99 ms": phase.p99Ms,
      "max ms": phase.maxMs,
      "over budget %": phase.overBudgetPct,
      "dropped %": phase.droppedPct
    }));
  }
}
