import type { WebSocket } from "ws";
import type { BotController } from "../../src/game/ai";
import type { FogMode } from "../../src/game/fog";
import type { Match } from "../../src/game/match";
import type { BotDifficulty, MatchPhase, SimEvent, TeamId } from "../../src/game/types";

export interface Client {
  id: string;
  socket: WebSocket;
  name: string;
  resumeToken: string;
  roomId: string | null;
  playerId: number | null;
  connectedAt: number;
  commandTimestamps: number[];
  authenticated: boolean;
}

export interface RoomPlayer {
  playerId: number;
  name: string;
  team: TeamId;
  /** Deployment pad this commander starts from, 0-3. Unique per room. */
  spawnSlot: number;
  isBot: boolean;
  difficulty: BotDifficulty | null;
  resumeToken: string | null;
  clientId: string | null;
  disconnectedAt: number | null;
}

export interface Room {
  id: string;
  code: string;
  practice: boolean;
  /** Game options chosen by the host when the room was created. */
  fogMode: FogMode;
  /** Map both commanders will play, changeable by the host in the lobby. */
  mapId: string;
  players: RoomPlayer[];
  match: Match | null;
  status: MatchPhase | "lobby";
  createdAt: number;
  lastUpdate: number;
  accumulator: number;
  snapshotAccumulator: number;
  pendingEvents: SimEvent[];
  /** One controller per AI seat. */
  bots: BotController[];
  finishedAt: number | null;
  startedAt: number | null;
}

export const MAX_DISCONNECT_SECONDS = 75;
export const ROOM_TTL_AFTER_FINISH_MS = 90_000;
