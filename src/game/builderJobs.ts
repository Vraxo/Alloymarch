import { MAX_BUILDER_QUEUE } from "./constants";
import { stopUnit } from "./movement";
import type { BuilderJob, MatchState, UnitState } from "./types";

/**
 * Builder job queue.
 *
 * A builder always has one active engineering order (`order.mode` plus
 * `order.targetId`) and an optional FIFO of jobs to begin afterwards. Issuing a
 * new job without `queue: true` replaces the active job and clears the queue;
 * issuing one with `queue: true` while the builder is working appends it.
 */

export function isBuilderWorking(unit: UnitState): boolean {
  return (unit.order.mode === "build" || unit.order.mode === "repair") && unit.order.targetId !== null;
}

export function builderQueueFull(unit: UnitState): boolean {
  return unit.jobQueue.length >= MAX_BUILDER_QUEUE;
}

export function clearBuilderQueue(unit: UnitState): void {
  unit.jobQueue = [];
}

/** Begin a job immediately, returning false when its target is no longer valid. */
export function startBuilderJob(unit: UnitState, job: BuilderJob, state: MatchState): boolean {
  const target = state.entities.find((entity) => entity.id === job.targetId);
  if (!target || target.team !== unit.team) return false;

  if (job.type === "build") {
    if (target.category !== "building" || target.built) return false;
    unit.order.mode = "build";
    unit.order.goal = { x: target.x, y: target.y };
  } else {
    if (target.hp >= target.maxHp) return false;
    unit.order.mode = "repair";
    unit.order.goal = null;
  }

  unit.order.targetId = target.id;
  unit.order.nextRepathAt = 0;
  unit.path = [];
  return true;
}

/**
 * Start a job, or append it when `queue` is set and the builder is already
 * working. The boolean result lets command application report how many
 * builders accepted the order.
 */
export function assignBuilderJob(unit: UnitState, job: BuilderJob, queue: boolean, state: MatchState): boolean {
  if (queue && isBuilderWorking(unit)) {
    const alreadyActive =
      unit.order.targetId === job.targetId &&
      ((job.type === "build" && unit.order.mode === "build") || (job.type === "repair" && unit.order.mode === "repair"));
    if (alreadyActive) return true;
    if (unit.jobQueue.some((queued) => queued.type === job.type && queued.targetId === job.targetId)) return true;
    if (builderQueueFull(unit)) return false;
    unit.jobQueue.push({ ...job });
    return true;
  }

  unit.jobQueue = [];
  return startBuilderJob(unit, job, state);
}

/** Skip stale queued targets, then begin the next valid job or go idle. */
export function promoteBuilderJob(unit: UnitState, state: MatchState): void {
  while (unit.jobQueue.length > 0) {
    const next = unit.jobQueue.shift();
    if (next && startBuilderJob(unit, next, state)) return;
  }
  stopUnit(unit);
}
