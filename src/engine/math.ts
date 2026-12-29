/**
 * Engine math.
 *
 * Small, host-neutral numeric primitives shared by the simulation and every
 * presentation layer. Nothing here imports Three.js, the DOM or `src/game`, so
 * the same helper can steer a tank on the server and fade a material on a phone
 * without either host inventing its own version.
 *
 * The simulation depends on these functions for *reproducibility*: one clamping
 * rule, one angle wrap, so a browser and the match server round the same
 * numbers the same way.
 */

/**
 * The engine sits *below* `src/game`, so it declares the two-number point it
 * needs instead of importing the simulation's `Vec2`. `Vec2` is structurally
 * identical, so every call site passes one without a cast.
 */
export interface Point {
  x: number;
  y: number;
}

export const PI = Math.PI;
export const TAU = Math.PI * 2;

/** Restrict a value to `[min, max]`. Returns `min` when `max < min`. */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** Restrict a value to `[0, 1]` — ratios, alphas, blend weights. */
export function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

/**
 * Restrict a value to a whole number of `[0, 255]` — the shape every pixel
 * write in the renderer needs (`ImageData` ignores out-of-range and NaN, which
 * is how a single bad blend used to show up as a random bright speck).
 */
export function clampByte(value: number): number {
  return clamp(Math.round(value), 0, 255);
}

/** Linear interpolation: `from` at `t = 0`, `to` at `t = 1`. */
export function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

/** Where `value` sits between `from` and `to`, as a ratio in `[0, 1]`. */
export function inverseLerp(value: number, from: number, to: number): number {
  if (from === to) return 0;
  return clamp01((value - from) / (to - from));
}

/** `inverseLerp` followed by `lerp`: remap a value from one range to another. */
export function remap(
  value: number,
  fromLow: number,
  fromHigh: number,
  toLow: number,
  toHigh: number
): number {
  return lerp(toLow, toHigh, inverseLerp(value, fromLow, fromHigh));
}

/** Move `value` toward `target` by at most `amount`, never overshooting. */
export function approach(value: number, target: number, amount: number): number {
  if (value < target) return Math.min(target, value + amount);
  return Math.max(target, value - amount);
}

/**
 * Frame-rate-independent smoothing factor for `lerp`.
 *
 * `lerp(current, target, damp(dt, rate))` converges at the same wall-clock
 * speed however often it is called, which a bare `lerp(current, target, 0.2)`
 * does not — that version is faster on a 120 Hz display than on a 30 Hz one.
 */
export function damp(dt: number, rate: number): number {
  return 1 - Math.exp(-rate * dt);
}

/** Fold any angle into `[-PI, PI]`, the shortest representation of its bearing. */
export function wrapAngle(angle: number): number {
  let wrapped = angle;
  // A loop rather than `%` because the remainder keeps the sign of its
  // dividend, which would put -3.5 radians in the wrong half plane.
  while (wrapped > PI) wrapped -= TAU;
  while (wrapped < -PI) wrapped += TAU;
  return wrapped;
}

/** Signed shortest rotation from `from` to `to`, in `[-PI, PI]`. */
export function angleDelta(from: number, to: number): number {
  return wrapAngle(to - from);
}

/**
 * Interpolate between two bearings the way a turret turns, not the way a number
 * grows: through the short side, never the long way round.
 *
 * Snap to the target once the remaining turn is negligible. Exponential smoothing
 * never actually arrives, and an angle that keeps changing by 1e-9 still forces the
 * renderer to recompute a quaternion for it on every frame forever.
 */
export function lerpAngle(from: number, to: number, t: number): number {
  const difference = angleDelta(from, to);
  if (Math.abs(difference) < 0.0001) return to;
  return wrapAngle(from + difference * t);
}

/** Bearing from one point to another, in world space (x right, y down). */
export function angleBetween(from: Point, to: Point): number {
  return Math.atan2(to.y - from.y, to.x - from.x);
}

/** Straight-line gap between two points. */
export function distance(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/**
 * Squared gap between two points, for comparisons only.
 *
 * Hot loops (separation, target scoring) ask "is this closer than r" thousands
 * of times a tick; the square root cannot change the outcome of a comparison.
 */
export function distanceSquared(a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return dx * dx + dy * dy;
}

/** Length of a raw offset, e.g. a projectile's remaining flight vector. */
export function magnitude(dx: number, dy: number): number {
  return Math.hypot(dx, dy);
}

/** Evenly spaced bearing for `index` of `count`, starting at `offset`. */
export function spreadAngle(index: number, count: number, offset = 0): number {
  if (count <= 0) return offset;
  return offset + (index / count) * TAU;
}

/**
 * Unit vector for a bearing, in world space.
 *
 * `y` grows downward on the field (row-major map), so a positive bearing turns
 * clockwise on screen, matching how the renderer orients hulls.
 */
export function directionOf(angle: number): Point {
  return { x: Math.cos(angle), y: Math.sin(angle) };
}
