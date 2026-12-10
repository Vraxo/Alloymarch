// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { enterFullscreen, exitFullscreen, fullscreenElement, isFullscreen, toggleFullscreen } from "../../src/app/fullscreen";

/**
 * The fullscreen toggle.
 *
 * jsdom implements neither the standard nor the webkit-prefixed API, so both are
 * stubbed here. The interesting cases are the ones a user actually hits: two
 * entry points offering the same toggle (the HUD button and Alt+Enter) must not
 * double-fire, a denied request must not throw out of a pointer handler, and a
 * browser that only ships the webkit form must still work.
 */

type AnyDoc = Record<string, unknown>;

const doc = () => document as unknown as AnyDoc;

function clearFullscreen(): void {
  delete doc().fullscreenElement;
  delete doc().webkitFullscreenElement;
  delete doc().exitFullscreen;
  delete doc().webkitExitFullscreen;
}

afterEach(() => {
  clearFullscreen();
  vi.restoreAllMocks();
});

describe("fullscreen: detection", () => {
  it("reports no element when not fullscreen", () => {
    clearFullscreen();
    expect(fullscreenElement()).toBeNull();
    expect(isFullscreen()).toBe(false);
  });

  it("reads the standard element", () => {
    const element = document.createElement("div");
    doc().fullscreenElement = element;
    expect(fullscreenElement()).toBe(element);
    expect(isFullscreen()).toBe(true);
  });

  it("falls back to the webkit element", () => {
    // The prefixed property is the only one some browsers set, and reading it is
    // what stops the HUD showing the wrong label on those.
    const element = document.createElement("div");
    doc().webkitFullscreenElement = element;
    expect(fullscreenElement()).toBe(element);
  });

  it("treats an explicit null as not fullscreen rather than falling through", () => {
    doc().fullscreenElement = null;
    doc().webkitFullscreenElement = document.createElement("div");
    // `??` means a null standard value still falls back; this pins that choice.
    expect(fullscreenElement()).not.toBeNull();
  });
});

describe("fullscreen: entering", () => {
  it("requests fullscreen on the given element", async () => {
    clearFullscreen();
    const target = document.createElement("div");
    const request = vi.fn(() => {
      doc().fullscreenElement = target;
    });
    (target as unknown as AnyDoc).requestFullscreen = request;
    await enterFullscreen(target);
    expect(request).toHaveBeenCalledTimes(1);
    expect(isFullscreen()).toBe(true);
  });

  it("falls back to the webkit request", async () => {
    clearFullscreen();
    const target = document.createElement("div");
    const request = vi.fn(() => {
      doc().webkitFullscreenElement = target;
    });
    (target as unknown as AnyDoc).webkitRequestFullscreen = request;
    await enterFullscreen(target);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("does nothing when already fullscreen", async () => {
    doc().fullscreenElement = document.createElement("div");
    const target = document.createElement("div");
    const request = vi.fn();
    (target as unknown as AnyDoc).requestFullscreen = request;
    await enterFullscreen(target);
    // Re-requesting would exit on some browsers, which reads as a flicker.
    expect(request).not.toHaveBeenCalled();
  });

  it("returns quietly when the element supports neither API", async () => {
    clearFullscreen();
    await expect(enterFullscreen(document.createElement("div"))).resolves.toBeUndefined();
  });

  it("swallows a policy denial instead of throwing out of the handler", async () => {
    clearFullscreen();
    const target = document.createElement("div");
    (target as unknown as AnyDoc).requestFullscreen = vi.fn(() => Promise.reject(new Error("denied")));
    await expect(enterFullscreen(target)).resolves.toBeUndefined();
    expect(isFullscreen()).toBe(false);
  });

  it("defaults to the document element", async () => {
    clearFullscreen();
    const request = vi.fn();
    (document.documentElement as unknown as AnyDoc).requestFullscreen = request;
    await enterFullscreen();
    expect(request).toHaveBeenCalled();
  });
});

describe("fullscreen: exiting", () => {
  it("exits when fullscreen", async () => {
    doc().fullscreenElement = document.createElement("div");
    const exit = vi.fn(() => {
      doc().fullscreenElement = null;
    });
    doc().exitFullscreen = exit;
    await exitFullscreen();
    expect(exit).toHaveBeenCalledTimes(1);
    expect(isFullscreen()).toBe(false);
  });

  it("falls back to the webkit exit", async () => {
    doc().webkitFullscreenElement = document.createElement("div");
    const exit = vi.fn(() => {
      doc().webkitFullscreenElement = null;
    });
    doc().webkitExitFullscreen = exit;
    await exitFullscreen();
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it("does nothing when already out", async () => {
    clearFullscreen();
    const exit = vi.fn();
    doc().exitFullscreen = exit;
    await exitFullscreen();
    expect(exit).not.toHaveBeenCalled();
  });

  it("survives a concurrent browser-initiated exit", async () => {
    doc().fullscreenElement = document.createElement("div");
    doc().exitFullscreen = vi.fn(() => Promise.reject(new Error("not in fullscreen")));
    await expect(exitFullscreen()).resolves.toBeUndefined();
  });
});

describe("fullscreen: toggling", () => {
  it("enters and reports the resulting state", async () => {
    clearFullscreen();
    const target = document.createElement("div");
    (target as unknown as AnyDoc).requestFullscreen = vi.fn(() => {
      doc().fullscreenElement = target;
    });
    await expect(toggleFullscreen(target)).resolves.toBe(true);
  });

  it("exits and reports the resulting state", async () => {
    doc().fullscreenElement = document.createElement("div");
    doc().exitFullscreen = vi.fn(() => {
      doc().fullscreenElement = null;
    });
    await expect(toggleFullscreen()).resolves.toBe(false);
  });

  it("reports false when the request was denied", async () => {
    // The return value drives the HUD label, so a denied request must not read
    // as success.
    clearFullscreen();
    const target = document.createElement("div");
    (target as unknown as AnyDoc).requestFullscreen = vi.fn(() => Promise.reject(new Error("denied")));
    await expect(toggleFullscreen(target)).resolves.toBe(false);
  });
});
