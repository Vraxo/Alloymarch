import { PROTOCOL_VERSION } from "./protocol";
import type { RoomInfo, ClientMessage, MatchStartInfo, ServerMessage } from "./protocol";
import type { FogMode } from "../game/fog";
import type { BotDifficulty, Command, MatchResult, MatchSnapshot, TeamId } from "../game/types";
import { clearPreference, PREF_KEYS, readText, writeText } from "../app/preferences";

/** Browser networking client with token-based reconnect for online matches. */

export type ConnectionState = "connecting" | "online" | "reconnecting" | "offline";

export interface OnlineHandlers {
  welcome: (message: { name: string; resumeToken: string }) => void;
  queueStatus: (message: { position: number; size: number }) => void;
  room: (message: RoomInfo) => void;
  roomClosed: (message: { reason: string }) => void;
  matchStart: (info: MatchStartInfo) => void;
  snapshot: (snapshot: MatchSnapshot) => void;
  matchEnd: (result: MatchResult) => void;
  opponentLeft: (message: { playerName: string; reconnectSeconds: number }) => void;
  opponentBack: (message: { playerName: string }) => void;
  error: (message: string) => void;
  connection: (state: ConnectionState) => void;
  ping: (milliseconds: number) => void;
}

type Listener = Partial<OnlineHandlers>;



export class OnlineClient {
  private socket: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private resumeToken: string | null = null;
  private reconnectAttempts = 0;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private closedByUser = false;
  private state: ConnectionState = "offline";
  private pendingName = "Commander";
  private latency = 0;
  private lastPingSentAt = 0;

  constructor(private readonly url?: string) {
    this.resumeToken = readText(PREF_KEYS.resumeToken);
  }

  get connectionState(): ConnectionState {
    return this.state;
  }

  get pingMs(): number {
    return this.latency;
  }

  get name(): string {
    return this.pendingName;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit<K extends keyof OnlineHandlers>(key: K, ...args: Parameters<OnlineHandlers[K]>): void {
    for (const listener of this.listeners) {
      const handler = listener[key];
      if (handler) (handler as (...values: unknown[]) => void)(...args);
    }
  }

  private endpoint(): string {
    if (this.url) return this.url;
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${protocol}//${window.location.host}/ws`;
  }

  async connect(name: string): Promise<void> {
    this.pendingName = name || "Commander";
    this.closedByUser = false;
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.send({ type: "hello", name: this.pendingName, version: PROTOCOL_VERSION });
      return;
    }
    this.setState("connecting");
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const socket = new WebSocket(this.endpoint());
      this.socket = socket;

      const timeout = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        socket.close();
        this.setState("offline");
        reject(new Error("Connection timed out."));
      }, 9000);

      socket.addEventListener("open", () => {
        this.setState("online");
        window.clearTimeout(timeout);
        this.reconnectAttempts = 0;
        socket.send(
          JSON.stringify({
            type: "hello",
            name: this.pendingName,
            version: PROTOCOL_VERSION,
            resumeToken: this.resumeToken ?? undefined
          })
        );
        this.startPing();
        if (!settled) {
          settled = true;
          resolve();
        }
      });

      socket.addEventListener("message", (event) => this.handleMessage(event.data));

      socket.addEventListener("close", () => {
        window.clearTimeout(timeout);
        this.stopPing();
        if (this.closedByUser) {
          this.setState("offline");
          return;
        }
        this.scheduleReconnect();
      });

      socket.addEventListener("error", () => {
        window.clearTimeout(timeout);
        if (!settled) {
          settled = true;
          this.setState("offline");
          reject(new Error("Could not reach the match server."));
        }
      });
    });
  }

  private scheduleReconnect(): void {
    if (this.closedByUser) return;
    if (this.reconnectAttempts > 18) {
      this.setState("offline");
      return;
    }
    this.setState("reconnecting");
    this.reconnectAttempts += 1;
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = window.setTimeout(() => {
      const socket = new WebSocket(this.endpoint());
      this.socket = socket;
      socket.addEventListener("open", () => {
        this.setState("online");
        socket.send(
          JSON.stringify({
            type: "hello",
            name: this.pendingName,
            version: PROTOCOL_VERSION,
            resumeToken: this.resumeToken ?? undefined
          })
        );
        this.startPing();
      });
      socket.addEventListener("message", (event) => this.handleMessage(event.data));
      socket.addEventListener("close", () => {
        this.stopPing();
        this.scheduleReconnect();
      });
      socket.addEventListener("error", () => {
        socket.close();
      });
    }, Math.min(6000, 800 * this.reconnectAttempts));
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = window.setInterval(() => {
      this.lastPingSentAt = performance.now();
      this.send({ type: "ping", time: this.lastPingSentAt });
    }, 3000);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) window.clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  private setState(state: ConnectionState): void {
    if (this.state === state) return;
    this.state = state;
    this.emit("connection", state);
  }

  private handleMessage(raw: string): void {
    let message: ServerMessage;
    try {
      message = JSON.parse(raw) as ServerMessage;
    } catch {
      return;
    }
    switch (message.type) {
      case "welcome":
        this.resumeToken = message.resumeToken;
        writeText(PREF_KEYS.resumeToken, message.resumeToken);
        this.emit("welcome", { name: message.name, resumeToken: message.resumeToken });
        break;
      case "queue-status":
        this.emit("queueStatus", { position: message.position, size: message.size });
        break;
      case "room":
        this.emit("room", {
          code: message.code,
          players: message.players,
          hostPlayerId: message.hostPlayerId,
          practice: message.practice,
          fogMode: message.fogMode,
          mapId: message.mapId,
          maxPlayers: message.maxPlayers,
          canStart: message.canStart,
          viewerPlayerId: message.viewerPlayerId
        });
        break;
      case "room-closed":
        this.emit("roomClosed", { reason: message.reason });
        break;
      case "match-start":
        this.emit("matchStart", message.info);
        break;
      case "snapshot":
        this.emit("snapshot", message.snapshot);
        break;
      case "match-end":
        // There is nothing to resume once a match is over.
        this.forgetResumeToken();
        this.emit("matchEnd", message.result);
        break;
      case "opponent-left":
        this.emit("opponentLeft", { playerName: message.playerName, reconnectSeconds: message.reconnectSeconds });
        break;
      case "opponent-back":
        this.emit("opponentBack", { playerName: message.playerName });
        break;
      case "error":
        if (message.message === "That match is no longer available.") this.forgetResumeToken();
        this.emit("error", message.message);
        break;
      case "protocol-mismatch":
        /*
         * Reconnecting cannot close a version gap, so stop trying. A reload
         * fetches the bundle the server is actually serving; anything else is
         * the client hammering a server it can never satisfy.
         */
        this.closedByUser = true;
        // The token is deliberately kept: after the reload the fresh bundle
        // still holds the seat in the paused match, and dropping it here would
        // guarantee the player loses one that was only ever a version away.
        this.setState("offline");
        this.emit(
          "error",
          `This client is out of date (v${message.clientVersion ?? "unknown"}); the server speaks v${message.serverVersion}. Reload the page.`
        );
        break;
      case "pong":
        this.latency = performance.now() - this.lastPingSentAt;
        this.emit("ping", this.latency);
        break;
      default:
        break;
    }
  }

  send(message: ClientMessage): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify(message));
  }

  sendCommand(command: Command): void {
    this.send({ type: "command", command });
  }

  findMatch(
    options: {
      practice?: boolean;
      difficulty?: BotDifficulty;
      fogMode?: FogMode;
      mapId?: string;
      size?: number;
    } = {}
  ): void {
    this.send({ type: "find-match", ...options });
  }

  cancelQueue(): void {
    this.send({ type: "cancel-queue" });
  }

  createRoom(
    options: { practice?: boolean; difficulty?: BotDifficulty; fogMode?: FogMode; mapId?: string } = {}
  ): void {
    this.send({ type: "create-room", ...options });
  }

  /** Host-only: move a seat to another team and/or deployment pad. */
  setSeat(playerId: number, seat: { team?: TeamId; spawnSlot?: number }): void {
    this.send({ type: "set-seat", playerId, ...seat });
  }

  /** Host-only: fill an open seat with an AI commander. */
  addBot(seat: { team?: TeamId; spawnSlot?: number; difficulty?: BotDifficulty } = {}): void {
    this.send({ type: "add-bot", ...seat });
  }

  /** Host-only: drop an AI commander by seat id. */
  removeBot(playerId: number): void {
    this.send({ type: "remove-bot", playerId });
  }

  /** Host-only: choose the map both sides play. */
  setMap(mapId: string): void {
    this.send({ type: "set-map", mapId });
  }

  /** Host-only: lock in the current seating and start. */
  startMatch(): void {
    this.send({ type: "start-match" });
  }

  joinRoom(code: string): void {
    this.send({ type: "join-room", code });
  }

  leaveRoom(): void {
    this.send({ type: "leave-room" });
    this.forgetResumeToken();
  }

  private forgetResumeToken(): void {
    this.resumeToken = null;
    clearPreference(PREF_KEYS.resumeToken);
  }

  surrender(): void {
    this.send({ type: "surrender" });
  }

  close(): void {
    this.closedByUser = true;
    this.stopPing();
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    this.socket?.close();
    this.socket = null;
    this.setState("offline");
  }
}
