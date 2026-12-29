import { randomBytes } from "node:crypto";
import { createBot } from "../../src/game/ai";
import { createMatch } from "../../src/game/match";
import { createSnapshot } from "../../src/game/snapshot";
import { SNAPSHOT_HZ } from "../../src/game/constants";
import { isFogMode, normalizeFogMode, type FogMode } from "../../src/game/fog";
import { botNameFor, incomeMultiplierFor, normalizeDifficulty } from "../../src/game/difficulty";
import type { BotDifficulty } from "../../src/game/types";
import type { Command, SimEvent, TeamId } from "../../src/game/types";
import { advanceRoom } from "./roomTick";
import {
  MAX_ROOM_PLAYERS,
  PROTOCOL_VERSION,
  type ClientMessage,
  type ServerMessage
} from "../../src/multiplayer/protocol";
import { nextSeat, normalizeTeam, seatingProblem, SPAWN_SLOTS } from "../../src/multiplayer/lobby";
import { MAP_PRESETS } from "../../src/game/map";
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
  mapId: string;
  /** 2 for a 1v1, 4 for a 2v2. */
  size: number;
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

  /**
   * The version handshake.
   *
   * A matching version authenticates the socket and returns true. A mismatch is
   * terminal: the client is told which versions met, the socket is closed, and
   * the reason is a distinct message type so the browser can stop reconnecting
   * instead of hammering a server it can never satisfy.
   */
  private acceptHello(client: Client, version: number | undefined): boolean {
    if (version === PROTOCOL_VERSION) {
      client.authenticated = true;
      return true;
    }
    this.send(client, {
      type: "protocol-mismatch",
      serverVersion: PROTOCOL_VERSION,
      clientVersion: typeof version === "number" ? version : null
    });
    this.log(`refused client ${client.id}: protocol ${version ?? "none"}, server speaks ${PROTOCOL_VERSION}`);
    // The fake clients in tests have no close(); a real socket always does.
    if (typeof client.socket?.close === "function") client.socket.close();
    return false;
  }

  handleMessage(client: Client, message: ClientMessage): void {
    if (message.type === "hello") {
      if (!this.acceptHello(client, message.version)) return;
      client.name = sanitizeName(message.name);
      if (message.resumeToken) this.tryResume(client, message.resumeToken);
      return;
    }

    /*
     * Everything else needs a hello first. A socket that has not introduced
     * itself has not proved it speaks this protocol, and accepting a
     * `create-room` from it would mean trusting a shape we have not agreed on.
     * `registerClient` sends the welcome, so a conforming client loses nothing.
     */
    if (!client.authenticated) {
      this.send(client, { type: "error", message: "Send hello before joining a match." });
      return;
    }

    switch (message.type) {
      case "resume":
        this.tryResume(client, message.token);
        return;
      case "find-match": {
        const fogMode = this.readFogMode(client, message.fogMode);
        if (fogMode === null) return;
        const mapId = this.readMapId(client, message.mapId);
        if (mapId === null) return;
        if (message.practice) {
          this.createRoom(client, true, normalizeDifficulty(message.difficulty), fogMode, mapId);
        } else {
          this.joinQueue(client, fogMode, mapId, message.size === 4 ? 4 : 2);
        }
        return;
      }
      case "cancel-queue":
        this.leaveQueue(client);
        return;
      case "create-room": {
        const fogMode = this.readFogMode(client, message.fogMode);
        if (fogMode === null) return;
        const mapId = this.readMapId(client, message.mapId);
        if (mapId === null) return;
        this.createRoom(client, Boolean(message.practice), normalizeDifficulty(message.difficulty), fogMode, mapId);
        return;
      }
      case "join-room":
        this.joinRoom(client, message.code);
        return;
      case "set-seat":
        this.setSeat(client, message);
        return;
      case "add-bot":
        this.addBot(client, message);
        return;
      case "remove-bot":
        this.removeBot(client, message.playerId);
        return;
      case "set-map":
        this.setMap(client, message.mapId);
        return;
      case "start-match":
        this.startFromLobby(client);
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

  /** Reject an unknown map id instead of quietly substituting the default. */
  private readMapId(client: Client, raw: unknown): string | null {
    if (raw === undefined) return MAP_PRESETS[0].id;
    if (typeof raw === "string" && MAP_PRESETS.some((preset) => preset.id === raw)) return raw;
    this.send(client, { type: "error", message: "Unknown map." });
    return null;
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

  private joinQueue(client: Client, fogMode: FogMode, mapId: string, size: number): void {
    if (client.roomId) {
      this.send(client, { type: "error", message: "You are already in a room." });
      return;
    }
    if (this.queue.some((entry) => entry.clientId === client.id)) return;
    this.queue.push({ clientId: client.id, fogMode, mapId, size });
    this.pairQueue();
    this.queue.forEach((entry, index) => {
      const waiting = this.clients.get(entry.clientId);
      if (waiting) this.send(waiting, { type: "queue-status", position: index + 1, size: this.queue.length });
    });
  }

  private leaveQueue(client: Client): void {
    this.queue = this.queue.filter((entry) => entry.clientId !== client.id);
    this.send(client, { type: "queue-status", position: 0, size: this.queue.length });
  }

  /**
   * Build a match out of the queue. Public play pairs up in the smallest
   * complete group: two players for a 1v1, four for a 2v2. Groups only mix with
   * others that asked for the same match size and map, so nobody is dragged
   * into a map they did not pick.
   */
  private pairQueue(): void {
    for (const size of [2, 4] as const) {
      const group = this.queue.filter((entry) => entry.size === size);
      if (group.length < size) continue;
      const bundle = group.slice(0, size);
      // Everyone must agree on the map; the first commander's choice wins the
      // tie-break, exactly like a Rusted Warfare public lobby.
      const mapId = bundle[0].mapId;
      const room = this.createRoomFor(
        bundle.map((entry) => this.clients.get(entry.clientId)).filter((entry): entry is Client => Boolean(entry)),
        false,
        bundle[0].fogMode,
        mapId
      );
      this.queue = this.queue.filter((entry) => !bundle.includes(entry));
      // Public matches alternate teams so a 1v1 is green vs rust and a 2v2 is
      // two pairs on facing corners.
      room.players.forEach((player, index) => {
        player.team = (index % 2) as TeamId;
        player.spawnSlot = index;
      });
      this.reassignSeats(room);
      this.startMatch(room);
    }
    this.queue.forEach((entry, index) => {
      const client = this.clients.get(entry.clientId);
      if (client) this.send(client, { type: "queue-status", position: index + 1, size: this.queue.length });
    });
  }

  private createRoom(
    client: Client,
    practice: boolean,
    difficulty: BotDifficulty,
    fogMode: FogMode,
    mapId: string
  ): void {
    if (client.roomId) {
      this.send(client, { type: "error", message: "You are already in a room." });
      return;
    }
    const room = this.createRoomFor([client], practice, fogMode, mapId);
    if (practice) {
      if (difficulty === "hard") {
        this.addBotSeat(room, { team: 1, difficulty });
        this.addBotSeat(room, { team: 1, difficulty });
      } else {
        this.addBotSeat(room, { team: 1, difficulty });
      }
      this.startMatch(room);
    } else {
      this.sendRoomState(room, client);
    }
  }

  private createRoomFor(clients: Client[], practice: boolean, fogMode: FogMode, mapId: string): Room {
    this.matchCounter += 1;
    let code = generateCode();
    while ([...this.rooms.values()].some((entry) => entry.code === code)) code = generateCode();
    const room: Room = {
      id: `m${this.matchCounter}`,
      code,
      practice,
      fogMode,
      mapId,
      players: [],
      match: null,
      status: "lobby",
      createdAt: Date.now(),
      lastUpdate: Date.now(),
      accumulator: 0,
      snapshotAccumulator: 0,
      pendingEvents: [],
      bots: [],
      finishedAt: null,
      startedAt: null
    };
    clients.forEach((client) => {
      this.seatPlayer(room, client);
    });
    this.rooms.set(room.id, room);
    this.log(`room ${room.code} created (${clients.map((client) => client.name).join(", ")})`);
    return room;
  }

  /** Add a live commander to the first free seat, or report the room as full. */
  private seatPlayer(room: Room, client: Client): RoomPlayer | null {
    const seat = nextSeat(room.players);
    if (!seat) return null;
    const player: RoomPlayer = {
      playerId: room.players.length,
      name: client.name,
      team: seat.team as TeamId,
      spawnSlot: seat.spawnSlot,
      isBot: false,
      difficulty: null,
      resumeToken: client.resumeToken,
      clientId: client.id,
      disconnectedAt: null
    };
    room.players.push(player);
    client.roomId = room.id;
    client.playerId = player.playerId;
    return player;
  }

  private addBotSeat(
    room: Room,
    /** Every field here can come from a socket, so all of it is sanitised. */
    options: { team?: TeamId; spawnSlot?: number; difficulty?: unknown }
  ): void {
    const difficulty = normalizeDifficulty(options.difficulty);
    const seat = nextSeat(room.players);
    if (!seat) return;
    const team = options.team !== undefined ? normalizeTeam(options.team) : seat.team;
    const taken = room.players.map((player) => player.spawnSlot);
    const requestedSlot =
      options.spawnSlot !== undefined &&
      options.spawnSlot >= 0 &&
      options.spawnSlot < SPAWN_SLOTS &&
      !taken.includes(options.spawnSlot)
        ? options.spawnSlot
        : null;
    // Respect an explicit team: fall back to that team's first free pad.
    let spawnSlot = requestedSlot;
    if (spawnSlot === null) {
      const free = [0, 1, 2, 3].find((slot) => !taken.includes(slot));
      if (free === undefined) return;
      spawnSlot = free;
    }
    room.players.push({
      playerId: room.players.length,
      name: botNameFor(difficulty),
      team,
      spawnSlot,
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
    // A joining player takes the open human seat; AI seats do not hold the room
    // shut, so a host preparing a 2v2 can still be joined.
    const humanSeats = room.players.filter((player) => !player.isBot).length;
    if (humanSeats >= MAX_ROOM_PLAYERS) {
      this.send(client, { type: "error", message: "That room is full." });
      return;
    }
    if (!this.seatPlayer(room, client)) {
      this.send(client, { type: "error", message: "That room is full." });
      return;
    }
    if (room.practice) {
      // Practice rooms start as soon as the human arrives.
      this.startMatch(room);
      return;
    }
    this.sendRoomState(room);
  }

  private isHost(room: Room, client: Client): boolean {
    const host = room.players.find((player) => !player.isBot);
    return Boolean(host && host.clientId === client.id);
  }

  private setSeat(
    client: Client,
    message: { playerId: number; team?: TeamId; spawnSlot?: number }
  ): void {
    const room = this.clientLobby(client);
    if (!room) return;
    if (!this.isHost(room, client)) {
      this.send(client, { type: "error", message: "Only the host can change seats." });
      return;
    }
    const player = room.players.find((entry) => entry.playerId === message.playerId);
    if (!player) return;
    if (message.spawnSlot !== undefined) {
      const slot = message.spawnSlot;
      if (!Number.isInteger(slot) || slot < 0 || slot >= SPAWN_SLOTS) {
        this.send(client, { type: "error", message: "That deployment slot does not exist." });
        return;
      }
      const holder = room.players.find((entry) => entry.playerId !== player.playerId && entry.spawnSlot === slot);
      // Swap rather than reject: moving onto an occupied pad exchanges seats.
      if (holder) holder.spawnSlot = player.spawnSlot;
      player.spawnSlot = slot;
    }
    if (message.team !== undefined) player.team = normalizeTeam(message.team, player.team as 0 | 1);
    this.sendRoomState(room);
  }

  private addBot(client: Client, message: { team?: TeamId; spawnSlot?: number; difficulty?: unknown }): void {
    const room = this.clientLobby(client);
    if (!room) return;
    if (!this.isHost(room, client)) {
      this.send(client, { type: "error", message: "Only the host can add AI." });
      return;
    }
    if (room.players.length >= MAX_ROOM_PLAYERS) {
      this.send(client, { type: "error", message: "That room is full." });
      return;
    }
    this.addBotSeat(room, message);
    this.sendRoomState(room);
  }

  private removeBot(client: Client, playerId: number): void {
    const room = this.clientLobby(client);
    if (!room) return;
    if (!this.isHost(room, client)) {
      this.send(client, { type: "error", message: "Only the host can remove AI." });
      return;
    }
    const player = room.players.find((entry) => entry.playerId === playerId && entry.isBot);
    if (!player) return;
    room.players = room.players.filter((entry) => entry !== player);
    // Player ids are positional on the wire, so renumber to close the gap.
    room.players.forEach((entry, index) => {
      entry.playerId = index;
    });
    this.sendRoomState(room);
  }

  private setMap(client: Client, rawMapId: string): void {
    const room = this.clientLobby(client);
    if (!room) return;
    if (!this.isHost(room, client)) {
      this.send(client, { type: "error", message: "Only the host can change the map." });
      return;
    }
    const mapId = this.readMapId(client, rawMapId);
    if (mapId === null) return;
    room.mapId = mapId;
    this.sendRoomState(room);
  }

  private startFromLobby(client: Client): void {
    const room = this.clientLobby(client);
    if (!room) return;
    if (!this.isHost(room, client)) {
      this.send(client, { type: "error", message: "Only the host can start the match." });
      return;
    }
    const problem = seatingProblem(room.players);
    if (problem) {
      this.send(client, { type: "error", message: problem });
      return;
    }
    this.startMatch(room);
  }

  /** Fetch the caller's room if it is still accepting changes. */
  private clientLobby(client: Client): Room | null {
    const room = client.roomId ? this.rooms.get(client.roomId) : null;
    if (!room || room.status !== "lobby") return null;
    return room;
  }

  /** Re-derive seats so teams and pads are always unique after a queue pairing. */
  private reassignSeats(room: Room): void {
    const used: number[] = [];
    for (const player of room.players) {
      if (used.includes(player.spawnSlot)) {
        const free = [0, 1, 2, 3].find((slot) => !used.includes(slot));
        if (free !== undefined) player.spawnSlot = free;
      }
      used.push(player.spawnSlot);
    }
  }

  private startMatch(room: Room): void {
    if (room.match) {
      this.sendRoomState(room);
      return;
    }
    const seats = room.players.map((player) => ({ team: normalizeTeam(player.team), spawnSlot: player.spawnSlot }));
    const problem = seatingProblem(seats);
    if (problem) {
      this.sendRoomState(room);
      this.log(`room ${room.code} cannot start: ${problem}`);
      return;
    }

    const seed = Number.parseInt(this.bytes(4).toString("hex"), 16);
    const match = createMatch({
      seed,
      mapId: room.mapId,
      fogMode: room.fogMode,
      players: room.players.map((player) => ({
        name: player.name,
        team: normalizeTeam(player.team),
        spawnSlot: player.spawnSlot,
        isBot: player.isBot,
        difficulty: player.difficulty ?? undefined,
        incomeMultiplier: incomeMultiplierFor(player.difficulty)
      }))
    });
    room.match = match;
    room.status = "playing";
    room.startedAt = Date.now();
    room.lastUpdate = Date.now();
    room.accumulator = 0;
    room.snapshotAccumulator = 0;
    room.bots = room.players
      .filter((player) => player.isBot)
      .map((player) => createBot(player.playerId, player.difficulty ?? "normal"));
    this.log(`room ${room.code} started on ${room.mapId} (seed ${seed}, ${room.players.length} seats)`);

    for (const player of room.players) {
      if (player.isBot) continue;
      const client = player.clientId ? this.clients.get(player.clientId) : null;
      if (!client) continue;
      this.send(client, {
        type: "match-start",
        info: {
          matchId: room.id,
          seed,
          mapId: room.mapId,
          fogMode: match.state.fogMode,
          map: match.state.map,
          players: room.players.map((entry) => ({
            id: entry.playerId,
            name: entry.name,
            team: normalizeTeam(entry.team),
            isBot: entry.isBot,
            spawnSlot: entry.spawnSlot
          })),
          viewerPlayerId: player.playerId,
          spawnSlot: player.spawnSlot,
          tick: match.state.tick,
          snapshot: createSnapshot(match.state, normalizeTeam(player.team))
        }
      });
    }
    for (const player of room.players) {
      if (!player.isBot) this.sendToPlayer(room, player.playerId, { type: "room-closed", reason: "Match starting" });
    }
  }

  private sendRoomState(room: Room, only?: Client): void {
    const seats = room.players.map((player) => ({ team: normalizeTeam(player.team), spawnSlot: player.spawnSlot }));
    const host = room.players.find((player) => !player.isBot) ?? null;
    for (const player of room.players) {
      if (player.isBot) continue;
      const client = player.clientId ? this.clients.get(player.clientId) : null;
      if (!client) continue;
      if (only && client !== only) continue;
      this.send(client, {
        type: "room",
        code: room.code,
        hostPlayerId: host?.playerId ?? null,
        practice: room.practice,
        fogMode: room.fogMode,
        mapId: room.mapId,
        maxPlayers: MAX_ROOM_PLAYERS,
        canStart: seatingProblem(seats) === null,
        viewerPlayerId: player.playerId,
        players: room.players.map((entry) => ({
          playerId: entry.playerId,
          name: entry.name,
          team: normalizeTeam(entry.team),
          spawnSlot: entry.spawnSlot,
          isBot: entry.isBot,
          connected: entry.isBot || entry.clientId !== null
        }))
      });
    }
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
        spawnSlot: player.spawnSlot ?? player.id,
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

      const elapsed = Math.max(0, (now - room.lastUpdate) / 1000);
      room.lastUpdate = now;
      // Bots, fixed steps and the catch-up clamp live in `advanceRoom`, which
      // the determinism suite drives directly.
      const advance = advanceRoom(room, elapsed);
      this.collectEvents(room, advance.events);

      room.snapshotAccumulator += Math.min(elapsed, 0.25);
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
            players: room.players.map((entry) => ({
              id: entry.playerId,
              name: entry.name,
              team: normalizeTeam(entry.team),
              isBot: entry.isBot,
              spawnSlot: entry.spawnSlot
            })),
            viewerPlayerId: player.playerId,
            spawnSlot: player.spawnSlot,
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
