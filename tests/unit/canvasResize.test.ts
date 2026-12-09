// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Regression cover for "the live simulation stays the same size when the window
 * grows, leaving the rest of the screen black".
 *
 * Two independent causes, both asserted here:
 *  1. three's `setSize(w, h)` (constructor form) writes an inline pixel width,
 *     which beats the stylesheet's `width: 100%`. Later resizes pass
 *     `updateStyle: false`, so the canvas stayed at its opening size forever.
 *  2. the cached menu backdrop re-parents its canvas between screens but kept
 *     observing the detached host, so nothing ever asked it to resize.
 */

const rendererCalls: { cssWidth: number | null; cssHeight: number | null; updateStyle: boolean | undefined }[] = [];
const observers: FakeObserver[] = [];

class FakeObserver {
  targets: Element[] = [];
  disconnected = false;
  observe(target: Element): void {
    this.targets.push(target);
  }
  disconnect(): void {
    this.disconnected = true;
    this.targets = [];
  }
  unobserve(): void {
    /* not used */
  }
  trigger(): void {
    for (const callback of [...this.callbacks]) callback([], this as unknown as ResizeObserver);
  }
  callbacks: ResizeObserverCallback[] = [];
  constructor(callback: ResizeObserverCallback) {
    this.callbacks.push(callback);
    observers.push(this);
  }
}

vi.mock("three", async () => {
  const actual = await vi.importActual<typeof import("three")>("three");
  class FakeRenderer {
    domElement: HTMLCanvasElement;
    shadowMap = { enabled: false, type: 0 };
    toneMapping = 0;
    toneMappingExposure = 1;
    constructor() {
      this.domElement = document.createElement("canvas");
      // Three's constructor form writes inline styles; mirror that exactly so
      // the test would catch a regression back to the styled call.
      this.domElement.style.width = "300px";
      this.domElement.style.height = "150px";
    }
    setPixelRatio(): void {
      /* fixed */
    }
    setSize(width: number, height: number, updateStyle?: boolean): void {
      const cssWidth = updateStyle === false ? null : width;
      const cssHeight = updateStyle === false ? null : height;
      rendererCalls.push({ cssWidth, cssHeight, updateStyle });
      if (updateStyle !== false) {
        this.domElement.style.width = `${width}px`;
        this.domElement.style.height = `${height}px`;
      }
      this.domElement.width = width;
      this.domElement.height = height;
    }
    render(): void {
      /* fixed */
    }
    dispose(): void {
      /* fixed */
    }
    forceContextLoss(): void {
      /* fixed */
    }
    setAnimationLoop(): void {
      /* fixed */
    }
    info = { render: { calls: 0 }, memory: { geometries: 0, textures: 0 } };
    capabilities = { isWebGL2: true, getMaxAnisotropy: () => 1 };
    getContext(): unknown {
      return {};
    }
  }
  return { ...actual, WebGLRenderer: FakeRenderer };
});

async function makeScene(width: number, height: number) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  Object.defineProperty(host, "clientWidth", { value: width, configurable: true });
  Object.defineProperty(host, "clientHeight", { value: height, configurable: true });
  const { BattleScene } = await import("../../src/battle/render3d/battleScene");
  const { createMap } = await import("../../src/game/map");
  const scene = new BattleScene(host, createMap(1, "dust-basin"), 0, "low");
  return { scene, host };
}

describe("battle canvas sizing", () => {
  afterEach(() => {
    rendererCalls.length = 0;
    observers.length = 0;
    document.body.innerHTML = "";
    vi.resetModules();
  });

  it("leaves canvas CSS sizing to the stylesheet so the window can grow it", async () => {
    vi.stubGlobal("ResizeObserver", FakeObserver);
    const { scene } = await makeScene(800, 600);
    const canvas = scene.renderer.domElement;
    // The very first call must not pin the canvas in pixels.
    expect(rendererCalls[0].updateStyle).toBe(false);
    expect(canvas.style.width).not.toBe("800px");
    expect(canvas.style.height).not.toBe("600px");
    // Explicit full-bleed sizing is in place instead.
    expect(canvas.style.width).toBe("100%");
    expect(canvas.style.height).toBe("100%");
    scene.dispose();
  });

  it("re-observes the new host when the menu re-parents the canvas", async () => {
    vi.stubGlobal("ResizeObserver", FakeObserver);
    const { scene, host } = await makeScene(640, 480);
    const canvas = scene.renderer.domElement;

    const nextHost = document.createElement("div");
    document.body.appendChild(nextHost);
    Object.defineProperty(nextHost, "clientWidth", { value: 1600, configurable: true });
    Object.defineProperty(nextHost, "clientHeight", { value: 900, configurable: true });
    nextHost.appendChild(canvas);

    scene.setHost(nextHost);
    expect(scene["container"]).toBe(nextHost);
    // The observer follows the canvas rather than staying on the detached node.
    const active = observers[observers.length - 1];
    expect(active.targets).toContain(nextHost);
    expect(active.targets).not.toContain(host);
    scene.dispose();
  });

  it("grows the drawing buffer to the new host size", async () => {
    vi.stubGlobal("ResizeObserver", FakeObserver);
    const { scene, host } = await makeScene(640, 480);
    const canvas = scene.renderer.domElement;
    expect(canvas.width).toBe(640);

    const wide = document.createElement("div");
    document.body.appendChild(wide);
    Object.defineProperty(wide, "clientWidth", { value: 1920, configurable: true });
    Object.defineProperty(wide, "clientHeight", { value: 1080, configurable: true });
    wide.appendChild(canvas);
    scene.setHost(wide);

    expect(canvas.width).toBe(1920);
    expect(canvas.height).toBe(1080);
    expect(scene["container"]).toBe(wide);
    void host;
    scene.dispose();
  });
});
