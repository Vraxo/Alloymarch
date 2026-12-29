/**
 * Fixed-step clock.
 *
 * Every host that advances the simulation faces the same three problems, and
 * each used to solve them with its own copy of the same eight lines:
 *
 * 1. A real frame is never exactly 1/30 s, but `stepMatch` only ever advances a
 *    whole simulation step, so elapsed time has to be banked and withdrawn.
 * 2. A device that falls behind must not compound the debt. The bank gets a
 *    ceiling and a frame gets a step budget, so a phone skips simulation
 *    instead of freezing while it chases a match it can never catch.
 * 3. A tab restored from the background reports a delta of minutes. Without a
 *    cap on the delta itself, the first frame back would burn the whole budget
 *    and the camera would teleport.
 *
 * `StepClock` owns those policies. The host keeps owning *what* a step means —
 * bots thinking, snapshots publishing — because that differs per host.
 *
 * Deliberately free of any scheduler and of the platform clock: the frame loop
 * stays in the host, so this same banking policy can be driven by a test, a
 * headless simulation, or the match server's ten-millisecond interval. The
 * timestamps handed to `tick` are whoever's running frames.
 */

export interface StepClockOptions {
  /** Length of one simulation step, in seconds. */
  stepSeconds: number;
  /**
   * Most steps one frame may run. Omit to let the caller decide each frame,
   * which is what the renderer does — the cap comes from the quality tier.
   */
  maxStepsPerFrame?: number;
  /**
   * Most steps of debt the bank may hold. Real time beyond this is discarded
   * rather than deferred: it is better to lose a few steps than to be slow
   * forever.
   */
  maxBacklogSteps?: number;
  /**
   * Most steps left in the bank after a frame has taken its share, which is the
   * variant a host wants when it would rather catch up to its budget and drop
   * the rest.
   */
  backlogAfterDrain?: number;
  /** Longest real-time delta accepted as a single frame, in seconds. */
  maxFrameSeconds?: number;
}

const DEFAULT_MAX_BACKLOG = Infinity;

export class StepClock {
  private readonly stepSeconds: number;
  private readonly maxStepsPerFrame: number | undefined;
  private readonly maxBacklogSteps: number;
  private readonly backlogAfterDrain: number | undefined;
  private readonly maxFrameSeconds: number;

  private accumulator = 0;
  private anchoredAt: number | null = null;
  private stepsRun = 0;

  constructor(options: StepClockOptions) {
    if (!(options.stepSeconds > 0)) throw new Error("stepSeconds must be positive");
    this.stepSeconds = options.stepSeconds;
    this.maxStepsPerFrame = options.maxStepsPerFrame;
    this.maxBacklogSteps = options.maxBacklogSteps ?? DEFAULT_MAX_BACKLOG;
    this.backlogAfterDrain = options.backlogAfterDrain;
    this.maxFrameSeconds = options.maxFrameSeconds ?? Infinity;
  }

  /** Whole simulation steps currently banked. */
  get backlogSteps(): number {
    return Math.floor(this.accumulator / this.stepSeconds);
  }

  /** Fraction of a step left unpaid, in seconds. */
  get remainder(): number {
    return this.accumulator;
  }

  /** Total steps handed out since construction, for tests and telemetry. */
  get totalSteps(): number {
    return this.stepsRun;
  }

  /**
   * Real seconds since the previous call to `tick`, clamped to
   * `maxFrameSeconds`, and re-anchors for the next one.
   *
   * The first call reports 0 rather than inventing a frame: a host that has
   * just built a scene should draw it at rest, not jump.
   *
   * Does not touch the step bank. A paused host can keep sampling frame times
   * for its quality watcher without accruing simulation debt.
   */
  tick(nowMs: number): number {
    const previous = this.anchoredAt;
    this.anchoredAt = nowMs;
    if (previous === null) return 0;
    // A negative delta means the clock went backwards (a restored tab, a
    // different clock source). Treat it as no time passed.
    const seconds = (nowMs - previous) / 1000;
    return Math.min(this.maxFrameSeconds, Math.max(0, seconds));
  }

  /** Re-anchor without emitting a delta, e.g. when resuming from a pause. */
  anchor(nowMs: number): void {
    this.anchoredAt = nowMs;
  }

  /** Add real elapsed time to the bank, subject to `maxBacklogSteps`. */
  add(elapsedSeconds: number): void {
    if (!(elapsedSeconds > 0)) return;
    this.accumulator = Math.min(
      this.accumulator + elapsedSeconds,
      this.stepSeconds * this.maxBacklogSteps
    );
  }

  /**
   * Take the steps this frame is allowed to run.
   *
   * @param maxStepsPerFrame overrides the construction budget for this call.
   * @returns how many steps the caller must advance.
   */
  drain(maxStepsPerFrame = this.maxStepsPerFrame): number {
    let steps = 0;
    const budget = maxStepsPerFrame ?? Infinity;
    while (this.accumulator >= this.stepSeconds && steps < budget) {
      this.accumulator -= this.stepSeconds;
      steps += 1;
    }
    this.stepsRun += steps;
    if (this.backlogAfterDrain !== undefined) {
      this.accumulator = Math.min(this.accumulator, this.stepSeconds * this.backlogAfterDrain);
    }
    return steps;
  }

  /** Forget the bank (a new match, a restarted demonstration). */
  reset(): void {
    this.accumulator = 0;
  }
}
