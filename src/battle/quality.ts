/**
 * Render quality tiers.
 *
 * Phones were rendering at a 2x-3x device pixel ratio with soft shadow maps and
 * antialiasing turned on — a full-screen framebuffer of up to 4x the CSS pixel
 * count, redrawn every frame. The tiers below cap the pixel ratio, the shadow
 * map and the scene's drawing distance to what a mobile GPU can actually hold
 * at 60 Hz, and can step down again at runtime if frames start to slip.
 */

export type QualityTier = "high" | "balanced" | "low";

export interface QualitySettings {
  tier: QualityTier;
  /** Device pixel ratio cap passed to the renderer. */
  pixelRatio: number;
  antialias: boolean;
  shadows: boolean;
  /** PCF soft filtering costs a lot on tile-based GPUs. */
  softShadows: boolean;
  shadowMapSize: number;
  /** Far-plane distance for scene fog. */
  viewDistance: number;
  /** Cap on simulation catch-up steps per rendered frame. */
  maxSimSteps: number;
}

const TIERS: Record<QualityTier, Omit<QualitySettings, "tier" | "pixelRatio"> & { pixelRatioCap: number }> = {
  high: {
    pixelRatioCap: 2,
    antialias: true,
    shadows: true,
    softShadows: true,
    shadowMapSize: 2048,
    viewDistance: 7000,
    maxSimSteps: 4
  },
  balanced: {
    pixelRatioCap: 1.5,
    antialias: false,
    shadows: true,
    softShadows: false,
    shadowMapSize: 1024,
    viewDistance: 6000,
    maxSimSteps: 3
  },
  low: {
    pixelRatioCap: 1,
    antialias: false,
    shadows: false,
    softShadows: false,
    shadowMapSize: 512,
    viewDistance: 4600,
    maxSimSteps: 2
  }
};

/**
 * Whether a WebGL2 context can be created at all.
 *
 * Two screens probed this with their own copy of the same seven lines. The probe
 * is not obvious: `getContext` returns `null` on a blocked or unsupported
 * context rather than throwing, but a driver that runs out of GPU memory *throws*,
 * and both have to be treated as "no battlefield for you". The context is released
 * immediately, because browsers cap live contexts at around sixteen and a leaked
 * probe would then starve the real renderer.
 */
export function webglAvailable(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const probe = document.createElement("canvas");
    const context = probe.getContext("webgl2");
    if (!context) return false;
    context.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether this device should be treated as a phone/tablet. Touch support alone
 * is not enough — laptops have touchscreens — so a coarse primary pointer plus
 * a small viewport is the combination that actually predicts a weak GPU.
 */
export function isMobileHardware(): boolean {
  if (typeof window === "undefined") return false;
  const coarse = window.matchMedia?.("(pointer: coarse)").matches ?? false;
  const narrow = Math.min(window.innerWidth, window.innerHeight) <= 820;
  const cores = navigator.hardwareConcurrency ?? 8;
  return (coarse && narrow) || (coarse && cores <= 4);
}

export function resolveQuality(tier?: QualityTier): QualitySettings {
  const chosen = tier ?? (isMobileHardware() ? "low" : "high");
  const preset = TIERS[chosen];
  const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
  return {
    tier: chosen,
    pixelRatio: Math.min(dpr, preset.pixelRatioCap),
    antialias: preset.antialias,
    shadows: preset.shadows,
    softShadows: preset.softShadows,
    shadowMapSize: preset.shadowMapSize,
    viewDistance: preset.viewDistance,
    maxSimSteps: preset.maxSimSteps
  };
}

/**
 * Small rolling frame-time watcher. If the average frame is consistently worse
 * than the budget, the caller is told to drop one tier; recovery upward is
 * deliberately not attempted, because oscillating quality is more distracting
 * than playing at a stable lower setting.
 */
export class FrameBudget {
  private samples: number[] = [];
  private triggers = 0;

  /**
   * @param repeats how many times this watcher may report a problem. Tiers are
   * a one-way ladder, so a quality watcher stops at one; the fog watcher wants
   * to keep listening, because a machine can be fine and then get busy.
   */
  constructor(
    private readonly budgetMs = 28,
    private readonly windowSize = 90,
    private readonly repeats = 1
  ) {}

  push(frameMs: number): boolean {
    if (this.triggers >= this.repeats) return false;
    this.samples.push(frameMs);
    if (this.samples.length < this.windowSize) return false;
    const average = this.samples.reduce((sum, value) => sum + value, 0) / this.samples.length;
    this.samples = [];
    if (average > this.budgetMs) {
      this.triggers += 1;
      return true;
    }
    return false;
  }
}

/** One step down, or undefined when already at the floor. */
export function downgrade(tier: QualityTier): QualityTier | undefined {
  if (tier === "high") return "balanced";
  if (tier === "balanced") return "low";
  return undefined;
}
