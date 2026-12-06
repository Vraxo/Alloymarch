import { describe, expect, it } from "vitest";
import { readRuntimeConfig, websocketUrlFor } from "../../src/app/runtimeConfig";

describe("static hosting configuration", () => {
  it("uses same-origin endpoints for the normal server build", () => {
    const config = readRuntimeConfig({});
    expect(config.onlineEnabled).toBe(true);
    expect(config.healthUrl).toBe("/api/health");
    expect(config.websocketUrl).toBeUndefined();
  });

  it("hides online play in a static build with no match server", () => {
    const config = readRuntimeConfig({ VITE_STATIC_HOST: "true" });
    expect(config.staticHost).toBe(true);
    expect(config.onlineEnabled).toBe(false);
  });

  it("can point a static build at a remote authoritative server", () => {
    const config = readRuntimeConfig({
      VITE_STATIC_HOST: "true",
      VITE_SERVER_URL: "https://matches.example.com/"
    });
    expect(config.onlineEnabled).toBe(true);
    expect(config.healthUrl).toBe("https://matches.example.com/api/health");
    expect(config.websocketUrl).toBe("wss://matches.example.com/ws");
  });

  it("preserves a server path and converts https to wss", () => {
    expect(websocketUrlFor("https://example.com/alloy")).toBe("wss://example.com/alloy/ws");
    expect(websocketUrlFor("http://127.0.0.1:8787")).toBe("ws://127.0.0.1:8787/ws");
  });

  it("disables online play for an invalid remote URL", () => {
    const config = readRuntimeConfig({ VITE_STATIC_HOST: "true", VITE_SERVER_URL: "not a url" });
    expect(config.onlineEnabled).toBe(false);
    expect(websocketUrlFor("ftp://example.com")).toBeUndefined();
  });
});
