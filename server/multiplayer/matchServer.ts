import { randomBytes } from "node:crypto";
import { botCommands, createBot } from "../../src/game/ai";
import { createMatch, stepMatch } from "../../src/game/match";
import { createSnapshot } from "../../src/game/snapshot";
import { SIM_DT, SNAPSHOT_HZ } from "../../src/game/constants";
import { isFogMode, normalizeFogMode, type FogMode } from "../../src/game/fog";
import type { Command, SimEvent, TeamId } from "../../src/game/types";
import type { ClientMessage, ServerMessage } from "../../src/multiplayer/protocol";
import type { Client, Room, RoomPlayer } from "../core/types";
import { MAX_DISCONNECT_SECONDS, ROOM_TTL_AFTER_FINISH_MS } from "../core/types";

/**
 * Authoritative multiplayer host.
 *
 * - Queues players for public matches, or creates private invite-code rooms.
 * - Runs one fixed-step simulation per room at the shared SIM_DT.
 * - Applies only validated commands, always with server-assigned player ids.
 * - Broadcasts fog-filtered snapshots at SNAPSHOT_HZ, never at sim rate.
 * - Pauses a match while a player is reconnecting, and resumes from the same tick.
 */

export interface MatchServerOptions {
  log?: (message: string, ...args: unknown[]) => void;
  randomBytes?: (size: number) => Buffer;
}

interface QueueEntry {
  clientId: string;
  fogMode: FogMode;
}

export class MatchServer {
  private clients = new Map<string, Client>();
  private rooms = new Map<string, Room>();
  private queue: QueueEntry[] = [];
  private log: (message: string, ...args: unknown[]) => void;
  private bytes: (size: number) => Buffer;
  private matchCounter = 0;

  constructor(options: MatchServerOptions = {}) {
    this.log = options.log ?? ((message, ...args) => console.log(`[match] ${message}`, ...args));
    this.bytes = options.randomBytes ?? ((size) => randomBytes(size));
  }

  registerClient(client: Client, name: string): void {
    this.clients.set(client.id, client);
    client.name = sanitizeName(name);
    client.resumeToken = this.bytes(24).toString("hex");
    this.send(client, {
      type: "welcome",
      clientId: client.id,
      name: client.name,
      resumeToken: client.resumeToken,
      serverTime: Date.now()
    });
  }

  get clientCount(): number {
    return this.clients.size;
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  handleMessage(client: Client, message: ClientMessage): void {
    switch (message.type) {
      case "hello":
        client.name = sanitizeName(message.name);
        if (message.resumeToken) this.tryResume(client, message.resumeToken);
        return;
      case "resume":
        this.tryResume(client, message.token);
        return;
      case "find-match": {
        const fogMode = this.readFogMode(client, message.fogMode);
        if (fogMode === null) return;
        if (message.practice) {
          this.createRoom(client, true, message.difficulty ?? "normal", fogMode);
        } else {
          this.joinQueue(client, fogMode);
        }
        return;
      }
      case "cancel-queue":
        this.leaveQueue(client);
        return;
      case "create-room": {
        const fogMode = this.readFogMode(client, message.fogMode);
        if (fogMode === null) return;
        this.createRoom(client, Boolean(message.practice), message.difficulty ?? "normal", fogMode);
        return;
      }
      case "join-room":
        this.joinRoom(client, message.code);
        return;
      case "leave-room":
        this.leaveRoom(client);
        return;
      case "command":
        this.handleCommand(client, message.command);
        return;
      case "surrender":
        this.handleSurrender(client);
        return;
      case "ping":
        this.send(client, { type: "pong", time: message.time, serverTime: Date.now() });
        return;
      default:
        this.send(client, { type: "error", message: "Unknown message." });
    }
  }

  /** Validate a requested fog mode instead of silently trusting the client. */
  private readFogMode(client: Client, raw: unknown): FogMode | null {
    if (raw === undefined) return normalizeFogMode(undefined);
    if (!isFogMode(raw)) {
      this.send(client, { type: "error", message: "Unknown fog mode." });
      return null;
    }
    return raw;
  }

  handleDisconnect(client: Client): void {
    this.leaveQueue(client);
    const room = client.roomId ? this.rooms.get(client.roomId) : null;
    if (room) {
      const player = room.players.find((entry) => entry.clientId === client.id);
      if (player) {
        player.clientId = null;
        player.disconnectedAt = Date.now();
        if (room.status === "lobby") {
          this.removeLobbyPlayer(room, player);
        } else if (room.status === "playing" && room.match) {
          const opponent = room.players.find((entry) => entry.playerId !== player.playerId && !entry.isBot);
          if (opponent) {
            this.sendToPlayer(room, opponent.playerId, {
              type: "opponent-left",
              playerName: player.name,
              reconnectSeconds: MAX_DISCONNECT_SECONDS
            });
          }
          this.log(`room ${room.code}: ${player.name} disconnected, match paused`);
        }
      }
    }
    this.clients.delete(client.id);
  }

  /* ---------------- Queue and rooms ---------------- */

  private joinQueue(client: Client, fogMode: FogMode): void {
    if (client.roomId) {
      this.send(client, { type: "error", message: "You are already in a room." });
      return;
    }
    if (this.queue.some((entry) => entry.clientId === client.id)) return;
    this.queue.push({ clientId: client.id, fogMode });
    this.pairQueue();
  }

  private leaveQueue(client: Client): void {
    this.queue = this.queue.filter((entry) => entry.clientId !== client.id);
    this.send(client, { type: "queue-status", position: 0, size: this.queue.length });
  }

  private pairQueue(): void {
    while (this.queue.length >= 2) {
      const firstEntry = this.queue.shift();
      const secondEntry = this.queue.shift();
      if (!firstEntry || !secondEntry) break;
      const first = this.clients.get(firstEntry.clientId);
      const second = this.clients.get(secondEntry.clientId);
      if (!first || !second) {
        if (first) this.queue.unshift(firstEntry);
        if (second) this.queue.unshift(secondEntry);
        break;
      }
      // The first commander in the queue hosts the match, so their game
      // options apply to both players just like a Rusted Warfare lobby.
      const room = this.createRoomFor([first, second], false, firstEntry.fogMode);
      this.startMatch(room);
    }
    this.queue.forEach((entry, index) => {
      const client = this.clients.get(entry.clientId);
      if (client) this.send(client, { type: "queue-status", position: index + 1, size: this.queue.length });
    });
  }

  private createRoom(client: Client, practice: boolean, difficulty: "easy" | "normal" | "hard", fogMode: FogMode): void {
    if (client.roomId) {
      this.send(client, { type: "error", message: "You are already in a room." });
      return;
    }
    const room = this.createRoomFor([client], practice, fogMode);
    if (practice) {
      this.addBotPlayer(room, difficulty);
      this.startMatch(room);
    } else {
      this.sendRoomState(room, client);
    }
  }

  private createRoomFor(clients: Client[], practice: boolean, fogMode: FogMode): Room {
    this.matchCounter += 1;
    let code = generateCode();
    while ([...this.rooms.values()].some((entry) => entry.code === code)) code = generateCode();
    const room: Room = {
      id: `m${this.matchCounter}`,
      code,
      practice,
      fogMode,
      players: [],
      match: null,
      status: "lobby",
      createdAt: Date.now(),
      lastUpdate: Date.now(),
      accumulator: 0,
      snapshotAccumulator: 0,
      pendingEvents: [],
      bot: null,
      finishedAt: null,
      startedAt: null
    };
    clients.forEach((client, index) => {
      const player: RoomPlayer = {
        playerId: index,
        name: client.name,
        team: index as TeamId,
        isBot: false,
        difficulty: null,
        resumeToken: client.resumeToken,
        clientId: client.id,
        disconnectedAt: null
      };
      room.players.push(player);
      client.roomId = room.id;
      client.playerId = index;
    });
    this.rooms.set(room.id, room);
    this.log(`room ${room.code} created (${clients.map((client) => client.name).join(", ")})`);
    return room;
  }

  private addBotPlayer(room: Room, difficulty: "easy" | "normal" | "hard"): void {
    const playerId = room.players.length;
    room.players.push({
      playerId,
      name: `${difficulty === "hard" ? "Veteran" : difficulty === "easy" ? "Recruit" : "Marshal"} AI`,
      team: playerId as TeamId,
      isBot: true,
      difficulty,
      resumeToken: null,
      clientId: null,
      disconnectedAt: null
    });
  }

  private joinRoom(client: Client, rawCode: string): void {
    if (client.roomId) {
      this.send(client, { type: "error", message: "Leave your current room first." });
      return;
    }
    if (typeof rawCode !== "string") {
      this.send(client, { type: "error", message: "Invalid room code." });
      return;
    }
    const code = rawCode.trim().toUpperCase();
    const room = [...this.rooms.values()].find((entry) => entry.code === code && entry.status === "lobby");
    if (!room) {
      this.send(client, { type: "error", message: "No open room with that code." });
      return;
    }
    if (room.players.length >= 2) {
      this.send(client, { type: "error", message: "That room is full." });
      return;
    }
    const playerId = 1;
    room.players.push({
      playerId,
      name: client.name,
      team: playerId as TeamId,
      isBot: false,
      difficulty: null,
      resumeToken: client.resumeToken,
      clientId: client.id,
      disconnectedAt: null
    });
    client.roomId = room.id;
    client.playerId = playerId;
    this.startMatch(room);
  }

  private startMatch(room: Room): void {
    if (!room.match) {
      const seed = Number.parseInt(this.bytes(4).toString("hex"), 16);
      const match = createMatch({
        seed,
        mapId: "dust-basin",
        fogMode: room.fogMode,
        players: room.players.map((player) => ({
          name: player.name,
          team: player.team,
          isBot: player.isBot,
          difficulty: player.difficulty ?? undefined,
          incomeMultiplier: player.difficulty === "hard" ? 1.15 : player.difficulty === "easy" ? 0.9 : 1
        }))
      });
      room.match = match;
      room.status = "playing";
      room.startedAt = Date.now();
      room.lastUpdate = Date.now();
      room.accumulator = 0;
      room.snapshotAccumulator = 0;
      const botPlayer = room.players.find((player) => player.isBot);
      if (botPlayer) room.bot = createBot(botPlayer.playerId, botPlayer.difficulty ?? "normal");
      this.log(`room ${room.code} started (seed ${seed})`);

      for (const player of room.players) {
        if (player.isBot) continue;
        const client = player.clientId ? this.clients.get(player.clientId) : null;
        if (!client) continue;
        this.send(client, {
          type: "match-start",
          info: {
            matchId: room.id,
            seed,
            mapId: room.match.state.map.id,
            fogMode: match.state.fogMode,
            map: room.match.state.map,
            players: room.players.map((entry) => ({ id: entry.playerId, name: entry.name, team: entry.team, isBot: entry.isBot })),
            viewerPlayerId: player.playerId,
            tick: match.state.tick,
            snapshot: createSnapshot(match.state, player.team)
          }
        });
      }
    } else {
      this.sendRoomState(room);
    }
    for (const player of room.players) {
      if (!player.isBot) this.sendToPlayer(room, player.playerId, { type: "room-closed", reason: "Match starting" });
    }
  }

  private sendRoomState(room: Room, only?: Client): void {
    const message: ServerMessage = {
      type: "room",
      code: room.code,
      hostPlayerId: room.players.find((player) => !player.isBot)?.playerId ?? null,
      practice: room.practice,
      fogMode: room.fogMode,
      players: room.players.map((player) => ({
        playerId: player.playerId,
        name: player.name,
        team: player.team,
        connected: player.isBot || player.clientId !== null
      }))
    };
    if (only) this.send(only, message);
    else for (const player of room.players) if (!player.isBot) this.sendToPlayer(room, player.playerId, message);
  }

  private removeLobbyPlayer(room: Room, player: RoomPlayer): void {
    room.players = room.players.filter((entry) => entry.playerId !== player.playerId);
    const client = player.clientId ? this.clients.get(player.clientId) : null;
    if (client) {
      client.roomId = null;
      client.playerId = null;
    }
    if (room.players.filter((entry) => !entry.isBot).length === 0) {
      this.rooms.delete(room.id);
      this.log(`room ${room.code} closed`);
    } else {
      this.sendRoomState(room);
    }
  }

  private leaveRoom(client: Client): void {
    const room = client.roomId ? this.rooms.get(client.roomId) : null;
    const player = room?.players.find((entry) => entry.clientId === client.id);
    client.roomId = null;
    client.playerId = null;
    if (!room || !player) return;

    if (room.status === "lobby") {
      this.removeLobbyPlayer(room, player);
      return;
    }

    if (room.status === "playing" && room.match) {
      const opponent = room.players.find((entry) => entry.playerId !== player.playerId);
      this.finishRoom(room, opponent?.team ?? null, "opponent-surrender");
    }
  }

  private handleCommand(client: Client, command: Command): void {
    const room = client.roomId ? this.rooms.get(client.roomId) : null;
    if (!room || room.status !== "playing" || !room.match) return;
    if (client.playerId === null) return;

    const now = Date.now();
    client.commandTimestamps = client.commandTimestamps.filter((timestamp) => now - timestamp < 1000);
    if (client.commandTimestamps.length > 60) {
      this.send(client, { type: "error", message: "Too many commands." });
      return;
    }
    client.commandTimestamps.push(now);

    const player = room.players.find((entry) => entry.playerId === client.playerId);
    if (!player || player.disconnectedAt !== null) return;

    const sanitized: Command = {
      ...command,
      playerId: client.playerId,
      tick: room.match.state.tick + 1
    };
    room.match.state.commandQueue.push(sanitized);
  }

  private handleSurrender(client: Client): void {
    const room = client.roomId ? this.rooms.get(client.roomId) : null;
    if (!room || !room.match || room.status !== "playing") return;
    const player = room.players.find((entry) => entry.clientId === client.id);
    if (!player) return;
    const winner = room.players.find((entry) => entry.team !== player.team);
    this.finishRoom(room, winner?.team ?? null, "surrender");
  }

  private finishRoom(room: Room, winnerTeam: TeamId | null, reason: string): void {
    if (!room.match) return;
    const state = room.match.state;
    state.phase = "finished";
    state.winnerTeam = winnerTeam;
    state.endedAt = state.time;
    room.status = "finished";
    room.finishedAt = Date.now();
    const result = {
      winnerTeam,
      durationSeconds: state.time,
      players: state.players.map((player) => ({
        id: player.id,
        team: player.team,
        name: player.name,
        credits: player.credits,
        income: player.income,
        alive: player.alive,
        isBot: player.isBot,
        stats: { ...player.stats }
      }))
    };
    for (const player of room.players) {
      if (player.isBot) continue;
      this.sendToPlayer(room, player.playerId, { type: "match-end", result });
    }
    this.log(`room ${room.code} finished: winner team ${winnerTeam} (${reason})`);
  }

  /* ---------------- Simulation loop ---------------- */

  tick(now = Date.now()): void {
    for (const room of this.rooms.values()) {
      if (room.status !== "playing" || !room.match) {
        if (room.status === "finished" && room.finishedAt && now - room.finishedAt > ROOM_TTL_AFTER_FINISH_MS) {
          this.rooms.delete(room.id);
        }
        continue;
      }

      const disconnected = room.players.find(
        (player) => !player.isBot && player.disconnectedAt !== null
      );
      if (disconnected) {
        const secondsAway = (now - (disconnected.disconnectedAt ?? now)) / 1000;
        const opponent = room.players.find((player) => player.playerId !== disconnected.playerId);
        if (secondsAway > MAX_DISCONNECT_SECONDS) {
          this.finishRoom(room, opponent?.team ?? null, "disconnect-timeout");
          continue;
        }
        room.lastUpdate = now;
        continue;
      }

      const elapsed = Math.min((now - room.lastUpdate) / 1000, 0.25);
      room.lastUpdate = now;
      room.accumulator += elapsed;

      let steps = 0;
      while (room.accumulator >= SIM_DT && steps < 8) {
        this.runBot(room);
        const events = stepMatch(room.match, SIM_DT);
        room.accumulator -= SIM_DT;
        steps += 1;
        this.collectEvents(room, events);
      }

      room.snapshotAccumulator += elapsed;
      const snapshotInterval = 1 / SNAPSHOT_HZ;
      if (room.snapshotAccumulator >= snapshotInterval) {
        room.snapshotAccumulator = 0;
        this.broadcastSnapshots(room);
      }

      if (room.match.state.phase === "finished" && room.status === "playing") {
        this.finishRoom(room, room.match.state.winnerTeam, "victory");
      }
    }
  }

  private runBot(room: Room): void {
    if (!room.bot || !room.match) return;
    const state = room.match.state;
    if (state.phase !== "playing") return;
    const commands = botCommands(state, room.bot);
    for (const command of commands) {
      state.commandQueue.push({ ...command, tick: state.tick + 1 });
    }
  }

  private collectEvents(room: Room, events: SimEvent[]): void {
    if (events.length === 0) return;
    room.pendingEvents.push(...events);
    if (room.pendingEvents.length > 60) room.pendingEvents = room.pendingEvents.slice(-60);
  }

  private broadcastSnapshots(room: Room): void {
    if (!room.match) return;
    const events = room.pendingEvents.splice(0, room.pendingEvents.length);
    for (const player of room.players) {
      if (player.isBot) continue;
      const client = player.clientId ? this.clients.get(player.clientId) : null;
      if (!client) continue;
      this.send(client, {
        type: "snapshot",
        snapshot: createSnapshot(room.match.state, player.team, events)
      });
    }
  }

  /* ---------------- Reconnect ---------------- */

  private tryResume(client: Client, token: string): void {
    for (const room of this.rooms.values()) {
      const player = room.players.find((entry) => entry.resumeToken === token && !entry.isBot);
      if (!player) continue;

      if (client.roomId && client.roomId !== room.id) this.leaveRoom(client);
      player.clientId = client.id;
      player.disconnectedAt = null;
      player.name = client.name || player.name;
      client.roomId = room.id;
      client.playerId = player.playerId;

      if (room.status === "playing" && room.match) {
        const opponent = room.players.find((entry) => entry.playerId !== player.playerId && !entry.isBot);
        if (opponent) {
          this.sendToPlayer(room, opponent.playerId, { type: "opponent-back", playerName: player.name });
        }
        this.send(client, {
          type: "match-start",
          info: {
            matchId: room.id,
            seed: room.match.state.seed,
            mapId: room.match.state.map.id,
            fogMode: room.match.state.fogMode,
            map: room.match.state.map,
            players: room.players.map((entry) => ({ id: entry.playerId, name: entry.name, team: entry.team, isBot: entry.isBot })),
            viewerPlayerId: player.playerId,
            tick: room.match.state.tick,
            snapshot: createSnapshot(room.match.state, player.team, [])
          }
        });
        room.lastUpdate = Date.now();
      } else {
        this.sendRoomState(room, client);
      }
      this.log(`room ${room.code}: ${player.name} resumed`);
      return;
    }
    this.send(client, { type: "error", message: "That match is no longer available." });
  }

  /* ---------------- Messaging ---------------- */

  private send(client: Client, message: ServerMessage): void {
    if (client.socket.readyState !== 1) return;
    client.socket.send(JSON.stringify(message));
  }

  private sendToPlayer(room: Room, playerId: number, message: ServerMessage): void {
    const player = room.players.find((entry) => entry.playerId === playerId);
    if (!player || player.isBot) return;
    const client = player.clientId ? this.clients.get(player.clientId) : null;
    if (client) this.send(client, message);
  }
}

function sanitizeName(name: unknown): string {
  const text = typeof name === "string" ? name : "";
  const cleaned = text.replace(/[^\p{L}\p{N} _.-]/gu, "").trim().slice(0, 18);
  return cleaned || "Commander";
}

function generateCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  const bytes = randomBytes(6);
  for (let index = 0; index < 6; index += 1) code += alphabet[bytes[index] % alphabet.length];
  return code;
}
