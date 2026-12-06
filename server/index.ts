import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { parseClientMessage } from "../src/multiplayer/protocol";
import type { Client } from "./core/types";
import { MatchServer } from "./multiplayer/matchServer";
import { serveStatic } from "./app/staticFiles";

/**
 * Alloymarch game server.
 *
 * Serves the production client bundle and hosts authoritative multiplayer
 * matches. In development Vite serves the client and proxies /api and /ws here.
 */

const DEFAULT_PORT = 8787;
const MAX_PAYLOAD_BYTES = 96 * 1024;
const TICK_INTERVAL_MS = 10;

export interface GameServerOptions {
  port?: number;
  host?: string;
  distDir?: string;
  log?: (message: string, ...args: unknown[]) => void;
}

export interface GameServer {
  server: ReturnType<typeof createServer>;
  matches: MatchServer;
  port: number;
  close: () => Promise<void>;
}

export async function startGameServer(options: GameServerOptions = {}): Promise<GameServer> {
  const port = options.port ?? Number(process.env.PORT ?? DEFAULT_PORT);
  const host = options.host ?? process.env.HOST ?? "0.0.0.0";
  const distDir = options.distDir ?? path.resolve(process.cwd(), "dist");
  const log = options.log ?? ((message, ...args) => console.log(message, ...args));
  const matches = new MatchServer({ log });

  const httpServer = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    if (request.url?.startsWith("/api/health")) {
      response.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        // A statically hosted client may check a remote match server's health.
        "Access-Control-Allow-Origin": "*"
      });
      response.end(
        JSON.stringify({
          ok: true,
          service: "alloymarch",
          clients: matches.clientCount,
          rooms: matches.roomCount,
          uptimeSeconds: Math.round(process.uptime())
        })
      );
      return;
    }
    if (existsSync(path.join(distDir, "index.html"))) {
      const handled = await serveStatic(distDir, request, response);
      if (handled) return;
    }
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(
      "<!doctype html><title>Alloymarch</title><body style='font-family:monospace;background:#14120f;color:#e8dcc8;padding:2rem'>" +
        "<h1>Alloymarch match server</h1><p>The client bundle was not found. Run <code>npm run build</code> or use the Vite dev server.</p>" +
        "</body>"
    );
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES });

  httpServer.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname !== "/ws") {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (webSocket) => {
      wss.emit("connection", webSocket, request);
    });
  });

  wss.on("connection", (socket: WebSocket) => {
    const client: Client = {
      id: randomBytes(10).toString("hex"),
      socket,
      name: "Commander",
      resumeToken: "",
      roomId: null,
      playerId: null,
      connectedAt: Date.now(),
      commandTimestamps: [],
      authenticated: false
    };
    matches.registerClient(client, client.name);

    socket.on("message", (data) => {
      const message = parseClientMessage(data.toString());
      if (!message) {
        socket.send(JSON.stringify({ type: "error", message: "Malformed message." }));
        return;
      }
      try {
        matches.handleMessage(client, message);
      } catch (error) {
        log("message handler error", error);
        socket.send(JSON.stringify({ type: "error", message: "Server error." }));
      }
    });

    socket.on("close", () => matches.handleDisconnect(client));
    socket.on("error", () => matches.handleDisconnect(client));
  });

  const ticker = setInterval(() => {
    try {
      matches.tick();
    } catch (error) {
      log("tick error", error);
    }
  }, TICK_INTERVAL_MS);
  ticker.unref?.();

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(port, host, () => {
      httpServer.removeListener("error", reject);
      resolve();
    });
  });

  const address = httpServer.address();
  const boundPort = typeof address === "object" && address ? address.port : port;
  log(`Alloymarch server listening on http://${host}:${boundPort}`);

  return {
    server: httpServer,
    matches,
    port: boundPort,
    close: async () => {
      clearInterval(ticker);
      for (const socket of wss.clients) socket.terminate();
      wss.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  };
}

const invokedDirectly = process.argv[1] && import.meta.url === `file://${process.argv[1]}`;
if (invokedDirectly) {
  startGameServer().catch((error) => {
    console.error("Failed to start Alloymarch server:", error);
    process.exitCode = 1;
  });
}
