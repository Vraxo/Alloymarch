import type { FogMode } from "../game/fog";
import type { BotDifficulty, Command, MatchMap, MatchResult, MatchSnapshot, TeamId } from "../game/types";

/** Wire protocol shared by the browser client and the match server. */

export interface LobbyPlayerInfo {
  playerId: number;
  name: string;
  team: TeamId;
  /** Deployment slot 0-3. Unique inside a room. */
  spawnSlot: number;
  isBot: boolean;
  connected: boolean;
}

export interface MatchStartInfo {
  matchId: string;
  seed: number;
  mapId: string;
  fogMode: FogMode;
  map: MatchMap;
  players: { id: number; name: string; team: TeamId; isBot: boolean; spawnSlot: number }[];
  viewerPlayerId: number;
  /** The viewer's own deployment slot, which is where the camera opens. */
  spawnSlot: number;
  tick: number;
  snapshot: MatchSnapshot;
}

/** How many commanders fit in one room. Four slots is 2v2. */
export const MAX_ROOM_PLAYERS = 4;

/** The `room` message payload, shared by the client handlers and the server. */
export interface RoomInfo {
  code: string;
  players: LobbyPlayerInfo[];
  hostPlayerId: number | null;
  practice: boolean;
  fogMode: FogMode;
  mapId: string;
  maxPlayers: number;
  /** True when the seating is legal and the host may start. */
  canStart: boolean;
  /** This viewer's seat, or null when watching. */
  viewerPlayerId: number | null;
}

export type ClientMessage =
  | { type: "hello"; name: string; resumeToken?: string }
  | {
      type: "find-match";
      practice?: boolean;
      difficulty?: BotDifficulty;
      fogMode?: FogMode;
      mapId?: string;
      /** 2 queues a 1v1, 4 queues a 2v2. */
      size?: number;
    }
  | { type: "cancel-queue" }
  | {
      type: "create-room";
      practice?: boolean;
      difficulty?: BotDifficulty;
      fogMode?: FogMode;
      mapId?: string;
    }
  | { type: "join-room"; code: string }
  | { type: "leave-room" }
  /** Host-only lobby edits: move a seat to a team and/or deployment slot. */
  | { type: "set-seat"; playerId: number; team?: TeamId; spawnSlot?: number }
  | { type: "add-bot"; team?: TeamId; spawnSlot?: number; difficulty?: BotDifficulty }
  | { type: "remove-bot"; playerId: number }
  | { type: "set-map"; mapId: string }
  | { type: "start-match" }
  | { type: "command"; command: Command }
  | { type: "resume"; token: string }
  | { type: "surrender" }
  | { type: "ping"; time: number };

export type ServerMessage =
  | { type: "welcome"; clientId: string; name: string; resumeToken: string; serverTime: number }
  | { type: "queue-status"; position: number; size: number }
  | {
      type: "room";
      code: string;
      players: LobbyPlayerInfo[];
      hostPlayerId: number | null;
      practice: boolean;
      fogMode: FogMode;
      mapId: string;
      maxPlayers: number;
      /** True when the host is allowed to start right now. */
      canStart: boolean;
      viewerPlayerId: number | null;
    }
  | { type: "room-closed"; reason: string }
  | { type: "match-start"; info: MatchStartInfo }
  | { type: "snapshot"; snapshot: MatchSnapshot }
  | { type: "match-end"; result: MatchResult }
  | { type: "opponent-left"; playerName: string; reconnectSeconds: number }
  | { type: "opponent-back"; playerName: string }
  | { type: "error"; message: string }
  | { type: "pong"; time: number; serverTime: number };

export const PRACTICE_DIFFICULTY_DEFAULT: BotDifficulty = "normal";

export function parseClientMessage(raw: string): ClientMessage | null {
  try {
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== "object") return null;
    const message = value as { type?: unknown };
    if (typeof message.type !== "string") return null;
    return value as ClientMessage;
  } catch {
    return null;
  }
}
