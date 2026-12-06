import { defineConfig } from "vite";

// Use the IPv4 loopback explicitly. On Windows, `localhost` can resolve to
// ::1 while the match server only listens on IPv4, and the failed IPv6
// connection surfaced in Vite as an opaque EACCES proxy error.
const gameServer = process.env.ALLOY_SERVER_URL ?? "http://127.0.0.1:8787";
const gameServerWs = gameServer.replace(/^http/, "ws");

export default defineConfig({
  // Relative URLs keep the same bundle working at /Alloymarch/ on GitHub Pages
  // as well as at the root of a local or production server.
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
