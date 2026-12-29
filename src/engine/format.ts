/**
 * Engine formatting.
 *
 * Display strings that both the HUD and the menu shell need, and that must not
 * drift apart: a commander who sees `$1,240` in the top bar and `$1240` in the
 * results table reasonably assumes one of them is wrong.
 *
 * Fixed to `en-US` grouping on purpose. The game's numbers are a debug surface
 * as much as a UI one — replays and desync reports quote them — and a locale
 * that switched the thousands separator would make two hosts look different
 * while simulating identically.
 */

const LOCALE = "en-US";

/** Floor a value and group thousands: `1234.7` → `"1,234"`. */
export function formatNumber(value: number): string {
  return Math.floor(value).toLocaleString(LOCALE);
}

/** A currency amount with its unit: `1234` → `"$1,234"`. */
export function formatCost(value: number, prefix = "$"): string {
  return `${prefix}${formatNumber(value)}`;
}

/** Seconds as `m:ss`, clamped at zero so a negative clock cannot render `-0:-1`. */
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${rest.toString().padStart(2, "0")}`;
}

import { clamp01 } from "./math";

/**
 * A 0..1 ratio as a whole percentage, e.g. `0.495` → `"50%"`.
 *
 * Progress bars need this in three places at once — the label, the command
 * footer and the minimap badge — and a bar that says 49% while its fill is
 * painted at 50% looks like a bug even when both halves are correct.
 */
export function formatPercent(ratio: number): string {
  return `${Math.round(clamp01(ratio) * 100)}%`;
}

/**
 * A 0..1 ratio as a CSS percentage, with enough precision that a bar animated
 * by writing this every frame does not visibly step.
 */
export function cssPercent(ratio: number): string {
  return `${(clamp01(ratio) * 100).toFixed(2)}%`;
}

/** CSS colour for a packed RGB number, always six digits: `0x0f` → `"#00000f"`. */
export function toCssColor(value: number): string {
  return `#${Math.max(0, Math.floor(value)).toString(16).padStart(6, "0")}`;
}
