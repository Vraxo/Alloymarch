// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { parseCaptureFlag } from "../../src/app/captureFlag";

/**
 * The capture is URL-gated, and the gate is the only part of it that can be got
 * wrong before any frame is measured: a typo would either start a capture in a
 * normal session or silently never start one. The flag is parsed strictly, and
 * a malformed value means "no capture" — never a half-configured one.
 */
describe("perf capture flag", () => {
  it("is absent without the parameter", () => {
    expect(parseCaptureFlag("")).toBeNull();
    expect(parseCaptureFlag("?foo=bar")).toBeNull();
    expect(parseCaptureFlag("?perfcapture=scripted")).toBeNull();
  });

  it("reads a bare scripted flag with the default phase length", () => {
    expect(parseCaptureFlag("?perfCapture")).toEqual({ mode: "scripted", phaseSeconds: 6 });
    expect(parseCaptureFlag("?perfCapture=scripted")).toEqual({ mode: "scripted", phaseSeconds: 6 });
    expect(parseCaptureFlag("?perfCapture=")).toEqual({ mode: "scripted", phaseSeconds: 6 });
  });

  it("accepts a phase length and clamps it to something a human can watch", () => {
    expect(parseCaptureFlag("?perfCapture=scripted:10")).toEqual({ mode: "scripted", phaseSeconds: 10 });
    // Below the floor a phase would be too short for p95 to mean anything.
    expect(parseCaptureFlag("?perfCapture=scripted:0.2")).toEqual({ mode: "scripted", phaseSeconds: 2 });
    expect(parseCaptureFlag("?perfCapture=scripted:600")).toEqual({ mode: "scripted", phaseSeconds: 60 });
  });

  it("falls back to the default for a length that is not a number", () => {
    expect(parseCaptureFlag("?perfCapture=scripted:soon")).toEqual({ mode: "scripted", phaseSeconds: 6 });
  });

  it("reads the manual flag, which has no phase length", () => {
    expect(parseCaptureFlag("?perfCapture=manual")).toEqual({ mode: "manual", phaseSeconds: 6 });
    expect(parseCaptureFlag("?perfCapture=manual:30")).toEqual({ mode: "manual", phaseSeconds: 6 });
  });

  it("refuses an unknown mode rather than guessing", () => {
    expect(parseCaptureFlag("?perfCapture=turbo")).toBeNull();
    expect(parseCaptureFlag("?perfCapture=SCRIPTED")).toBeNull();
  });
});
