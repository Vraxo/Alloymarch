import { describe, expect, it, vi } from "vitest";
import { attractSession } from "../../src/app/attractSession";
import type { AttractMode } from "../../src/app/attractMode";

function fakeAttractor(): AttractMode & {
  suspends: number;
  resumes: number;
  destroyed: number;
  hosts: HTMLElement[];
} {
  const fake = {
    suspends: 0,
    resumes: 0,
    destroyed: 0,
    hosts: [] as HTMLElement[],
    suspend() {
      this.suspends += 1;
    },
    resume() {
      this.resumes += 1;
    },
    setHostActive(active: boolean) {
      if (active) this.resume();
      else this.suspend();
    },
    setHost(host: HTMLElement) {
      this.hosts.push(host);
    },
    destroy() {
      this.destroyed += 1;
    }
  };
  return fake as unknown as AttractMode & typeof fake;
}

describe("menu backdrop session", () => {
  it("builds the attract match once and parks it between screens", () => {
    attractSession.release();
    const factory = vi.fn(() => fakeAttractor());
    const first = attractSession.attach(factory);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(attractSession.isRunning).toBe(true);

    // Walking Settings → Command must not rebuild the simulation.
    attractSession.park();
    expect(attractSession.isRunning).toBe(false);
    const second = attractSession.attach(factory);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
    expect(attractSession.isRunning).toBe(true);

    // Only entering a match releases the GPU context.
    attractSession.release();
    expect(attractSession.current).toBeNull();
    expect((first as unknown as { destroyed: number }).destroyed).toBe(1);
  });

  it("re-parents the same scene instead of rebuilding it", () => {
    attractSession.release();
    const instance = attractSession.attach(() => fakeAttractor());
    const host = {} as HTMLElement;
    attractSession.bindHost(host);
    expect((instance as unknown as { hosts: HTMLElement[] }).hosts).toEqual([host]);
    attractSession.release();
  });

  it("leaves the loop running after attach, instead of suspending it again", () => {
    // `attach` used to call `setHostActive(true)` and then `suspend()` in the
    // same breath. `resume()` schedules the first animation frame and
    // `suspend()` cancels it, so the session reported itself as running while
    // nothing advanced at all: the menu simulation froze on its first frame.
    attractSession.release();
    const instance = attractSession.attach(() => fakeAttractor()) as unknown as {
      resumes: number;
      suspends: number;
    };
    expect(instance.resumes).toBe(1);
    expect(instance.suspends).toBe(0);
    attractSession.release();
  });
});
