// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OnlineClient } from "../../src/multiplayer/onlineClient";
import { PROTOCOL_VERSION } from "../../src/multiplayer/protocol";

/**
 * The browser's half of the version handshake.
 *
 * The server refusing a stale client is only useful if the stale client stops
 * trying. Without this, a tab left open across a deploy would reconnect on its
 * backoff schedule forever, and the reason — "your client is older than the
 * server" — would never reach the person holding the laptop.
 *
 * A stub socket rather than a real server, because the case under test is one
 * the current client cannot produce: it would have to be built against another
 * version.
 */

class StubSocket {
  static instances: StubSocket[] = [];
  static OPEN = 1;

  readyState = 0;
  sent: string[] = [];
  listeners = new Map<string, ((event: unknown) => void)[]>();

  constructor(readonly url: string) {
    StubSocket.instances.push(this);
  }

  addEventListener(type: string, handler: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(handler);
    this.listeners.set(type, list);
  }

  send(payload: string): void {
    this.sent.push(payload);
  }

  close(): void {
    this.readyState = 3;
    this.emit("close", {});
  }

  emit(type: string, event: unknown): void {
    for (const handler of this.listeners.get(type) ?? []) handler(event);
  }

  /** What the server would do: open the socket, then deliver a message. */
  deliver(message: unknown): void {
    this.emit("message", { data: JSON.stringify(message) });
  }
}

describe("protocol mismatch in the browser client", () => {
  let original: typeof globalThis.WebSocket;

  beforeEach(() => {
    original = globalThis.WebSocket;
    StubSocket.instances = [];
    globalThis.WebSocket = StubSocket as unknown as typeof globalThis.WebSocket;
    window.localStorage.clear();
  });

  afterEach(() => {
    globalThis.WebSocket = original;
    vi.useRealTimers();
  });

  it("states the version it speaks when it says hello", async () => {
    const client = new OnlineClient("ws://stub/ws");
    const connecting = client.connect("Vanguard");
    const socket = StubSocket.instances[0];
    socket.readyState = StubSocket.OPEN;
    socket.emit("open", {});
    await connecting;

    const hello = JSON.parse(socket.sent[0]) as { type: string; version: number };
    expect(hello.type).toBe("hello");
    expect(hello.version).toBe(PROTOCOL_VERSION);
    client.close();
  });

  it("goes offline on a mismatch instead of reconnecting forever", async () => {
    vi.useFakeTimers();
    const client = new OnlineClient("ws://stub/ws");
    const errors: string[] = [];
    const states: string[] = [];
    client.subscribe({
      error: (message) => errors.push(message),
      connection: (state) => states.push(state)
    });

    const connecting = client.connect("Vanguard");
    const socket = StubSocket.instances[0];
    socket.readyState = StubSocket.OPEN;
    socket.emit("open", {});
    await connecting;

    socket.deliver({ type: "protocol-mismatch", serverVersion: PROTOCOL_VERSION + 1, clientVersion: PROTOCOL_VERSION });
    // The server closes the socket immediately afterwards.
    socket.close();

    expect(client.connectionState).toBe("offline");
    expect(errors.join(" ")).toContain("out of date");
    expect(errors.join(" ")).toMatch(/Reload/);

    // The point of the message: no reconnect is scheduled. A new socket after
    // half a minute of fake time would mean the tab is hammering a server it
    // can never satisfy.
    const socketsBefore = StubSocket.instances.length;
    vi.advanceTimersByTime(30_000);
    expect(StubSocket.instances.length).toBe(socketsBefore);
    expect(states.at(-1)).toBe("offline");
  });

  it("ignores a message type it does not know", async () => {
    const client = new OnlineClient("ws://stub/ws");
    const connecting = client.connect("Vanguard");
    const socket = StubSocket.instances[0];
    socket.readyState = StubSocket.OPEN;
    socket.emit("open", {});
    await connecting;

    // A newer server sending a message this build has never heard of must be a
    // no-op, not a thrown exception in the middle of a match.
    expect(() => socket.deliver({ type: "something-new", payload: 1 })).not.toThrow();
    expect(client.connectionState).toBe("online");
    client.close();
  });
});
