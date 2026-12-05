import { defineConfig } from "vite";

const gameServer = process.env.ALLOY_SERVER_URL ?? "http://localhost:8787";
const gameServerWs = gameServer.replace(/^http/, "ws");

export default defineConfig({
  base: "./",
  server: {
    host: "0.0.0.0",
    port: 5173,
    strictPort: false,
    allowedHosts: true,
    // Development: Vite serves the client and forwards match traffic to the
    // authoritative game server. Production: the game server serves dist itself.
    proxy: {
      "/api": { target: gameServer, changeOrigin: true },
      "/ws": { target: gameServerWs, ws: true, changeOrigin: true }
    }
  },
  preview: {
    host: "0.0.0.0",
    allowedHosts: true
  },
  build: {
    target: "es2022",
    sourcemap: true
  }
});
