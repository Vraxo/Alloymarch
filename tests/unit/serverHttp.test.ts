import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Socket } from "node:net";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startGameServer, type GameServer } from "../../server/index";

/**
 * The HTTP side of the game server, over a real socket.
 *
 * These use raw requests rather than a client library because two of the cases
 * below are only reachable by sending a request line a well-behaved client would
 * normalise away — which is exactly why they went unnoticed.
 *
 * Both were live bugs, found while writing the match-server suite:
 *
 * 1. The static handler checked containment with `candidate.startsWith(root)`.
 *    With the bundle in `dist`, a request for `/..%2fdist-evil/secret.txt`
 *    resolved to a sibling directory and was served with 200 OK. The prefix test
 *    has no notion of a path boundary, so `dist-something` looks like `dist`.
 * 2. `decodeURIComponent` was called outside a try. A request for `/%E0%A4%A`
 *    threw, nothing caught it, and the whole process exited — taking every live
 *    multiplayer match with it, unauthenticated, with one request.
 */

let server: GameServer;
let base: string;
let sandbox: string;

/** A raw HTTP request, so the request line reaches the server unmodified. */
function rawRequest(pathLine: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = new Socket();
    socket.connect(server.port, "127.0.0.1", () => {
      socket.write(`GET ${pathLine} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`);
    });
    let buffer = "";
    socket.setTimeout(4000, () => {
      socket.destroy();
      reject(new Error(`timeout on ${pathLine}`));
    });
    socket.on("data", (chunk) => {
      buffer += chunk.toString();
    });
    socket.on("end", () => {
      const [head, ...rest] = buffer.split("\r\n\r\n");
      const status = Number(head.split(" ")[1]);
      resolve({ status, body: rest.join("\r\n\r\n") });
    });
    socket.on("error", reject);
  });
}

beforeAll(async () => {
  // A bundle beside a sibling directory with the bundle's name as a prefix: the
  // shape the prefix check gets wrong.
  sandbox = mkdtempSync(join(tmpdir(), "alloymarch-http-"));
  const dist = join(sandbox, "dist");
  mkdirSync(join(dist, "assets"), { recursive: true });
  mkdirSync(join(sandbox, "dist-secrets"), { recursive: true });
  writeFileSync(join(dist, "index.html"), "<!doctype html><title>game</title>");
  writeFileSync(join(dist, "assets", "app.js"), "console.log(1)");
  writeFileSync(join(sandbox, "dist-secrets", "secret.txt"), "TOP-SECRET-VALUE");
  writeFileSync(join(sandbox, "outside.txt"), "OUTSIDE-THE-BUNDLE");

  server = await startGameServer({ port: 0, host: "127.0.0.1", distDir: dist, log: () => {} });
  base = `http://127.0.0.1:${server.port}`;
});

afterAll(async () => {
  await server?.close();
  if (sandbox) rmSync(sandbox, { recursive: true, force: true });
});

describe("server: static files", () => {
  it("serves the bundle entry point at the root", async () => {
    const response = await fetch(`${base}/`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("game");
  });

  it("serves an asset with the right content type and a long cache", async () => {
    const response = await fetch(`${base}/assets/app.js`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("javascript");
    expect(response.headers.get("cache-control")).toContain("immutable");
  });

  it("falls back to the entry point for an unknown path, for client-side routing", async () => {
    const response = await fetch(`${base}/some/deep/route`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("game");
  });

  it("leaves /api and /ws to their own handlers", async () => {
    const response = await fetch(`${base}/api/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, service: "alloymarch" });
  });
});

describe("server: request paths outside the bundle", () => {
  it("refuses an encoded traversal into a sibling directory", async () => {
    // The regression. `dist-secrets` shares a prefix with `dist`, so a plain
    // startsWith allowed it and the file came back with 200.
    const response = await rawRequest("/..%2fdist-secrets%2fsecret.txt");
    expect(response.status).toBe(403);
    expect(response.body).not.toContain("TOP-SECRET-VALUE");
  });

  it("refuses traversal in its dotted form too", async () => {
    const response = await rawRequest("/%2e%2e%2fdist-secrets%2fsecret.txt");
    expect(response.status).toBe(403);
    expect(response.body).not.toContain("TOP-SECRET-VALUE");
  });

  it("refuses a file that is outside the bundle but not a sibling", async () => {
    const response = await rawRequest("/..%2foutside.txt");
    expect(response.status).toBe(403);
    expect(response.body).not.toContain("OUTSIDE-THE-BUNDLE");
  });

  it("answers a malformed percent-encoding instead of crashing", async () => {
    // The regression that mattered most: this used to throw out of the request
    // handler and terminate the process. If it still did, this test would not
    // fail — the whole run would die — which the assertion below catches.
    const response = await rawRequest("/%E0%A4%A");
    expect(response.status).toBe(400);
  });

  it("is still serving after the malformed request", async () => {
    // Proves the process survived, which is the point of the 400.
    const response = await fetch(`${base}/api/health`);
    expect(response.status).toBe(200);
  });
});

describe("server: websocket handshake", () => {
  it("rejects a malformed client message without dropping the connection", async () => {
    const { WebSocket } = await import("ws");
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
    const messages: string[] = [];
    socket.on("message", (data) => messages.push(data.toString()));
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    socket.send("{not json");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(messages.join("\n")).toContain("Malformed message.");
    expect(socket.readyState).toBe(WebSocket.OPEN);
    socket.close();
  });
});
