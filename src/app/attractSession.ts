import type { AttractMode } from "./attractMode";

/**
 * One live menu skirmish, shared by every out-of-battle screen.
 *
 * The title screen used to own its attract simulation, which meant walking
 * Settings → Command (or into the manual and back) tore down a WebGL context,
 * built a new map, and fast-forwarded 52 seconds of AI-vs-AI match before a
 * single frame could be drawn. That was the one-to-two second freeze.
 *
 * Instead the session is created once and *parked*: leaving a screen the
 * backdrop survives on, the scene is put to sleep and only re-attached when a
 * screen with a (new) backdrop host asks for it. Nothing about the match, the
 * terrain or the GPU resources is rebuilt.
 */
class AttractSession {
  private instance: AttractMode | null = null;
  /** Live instance with a running frame loop, owned by the current screen. */
  private running = false;
  private readonly listeners = new Set<(active: boolean) => void>();

  get current(): AttractMode | null {
    return this.instance;
  }

  get isRunning(): boolean {
    return this.running;
  }

  /**
   * Build once, or hand back the instance that already exists.
   *
   * The instance is *not* suspended afterwards. Suspending here cancelled the
   * first animation frame that `setHostActive(true)` had just scheduled, so
   * `running` was true, `isRunning` reported true, and nothing ever advanced —
   * the "simulation is still frozen in the main menu" bug. The caller binds the
   * host immediately after this returns; the loop simply runs until then.
   */
  attach(factory: () => AttractMode): AttractMode {
    if (!this.instance) this.instance = factory();
    this.instance.setHostActive(true);
    this.running = true;
    this.emit();
    return this.instance;
  }

  /** Park the backdrop: no frames, no simulation, no context loss. */
  park(): void {
    if (!this.instance || !this.running) return;
    this.instance.suspend();
    this.running = false;
    this.emit();
  }

  /** Re-parent the existing scene into a fresh host element. */
  bindHost(host: HTMLElement): void {
    this.instance?.setHost(host);
  }

  /** Tear the whole thing down (only when the app itself is going away). */
  release(): void {
    this.instance?.destroy();
    this.instance = null;
    this.running = false;
    this.emit();
  }

  subscribe(listener: (active: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const listener of this.listeners) listener(this.running);
  }
}

export const attractSession = new AttractSession();
