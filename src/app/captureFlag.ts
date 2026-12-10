/**
 * The `?perfCapture=` gate.
 *
 * Kept in its own module with no imports, so `main.ts` can read the flag and
 * decide whether to load the capture without dragging in the battle layer. The
 * capture itself is imported dynamically only when this returns a config.
 */

/** Seconds per scripted phase. Long enough for p95 to mean something. */
export const DEFAULT_PHASE_SECONDS = 6;
export const MIN_PHASE_SECONDS = 2;
export const MAX_PHASE_SECONDS = 60;

export type CaptureMode = "scripted" | "manual";

/**
 * Parse the flag, or return null when it is absent or malformed.
 *
 * Strict on purpose: an unknown mode means "no capture", never a
 * half-configured one. `?perfCapture=scripted:10` sets ten seconds per phase.
 */
export function parseCaptureFlag(search: string): { mode: CaptureMode; phaseSeconds: number } | null {
  let raw: string | null;
  try {
    raw = new URLSearchParams(search).get("perfCapture");
  } catch {
    // A search string that cannot be parsed is a search string without a flag.
    return null;
  }
  if (raw === null) return null;
  const [mode, seconds] = raw.split(":");
  if (mode === "manual") return { mode: "manual", phaseSeconds: DEFAULT_PHASE_SECONDS };
  if (mode === "" || mode === "scripted") {
    const parsed = Number(seconds);
    const phaseSeconds =
      Number.isFinite(parsed) && seconds !== undefined && seconds.trim() !== ""
        ? Math.min(MAX_PHASE_SECONDS, Math.max(MIN_PHASE_SECONDS, parsed))
        : DEFAULT_PHASE_SECONDS;
    return { mode: "scripted", phaseSeconds };
  }
  return null;
}
