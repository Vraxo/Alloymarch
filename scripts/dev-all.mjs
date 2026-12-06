#!/usr/bin/env node
/**
 * Development orchestrator: runs the Vite client and the authoritative match
 * server side by side with prefixed logs, and tears both down together.
 *
 *   npm run dev:all
 */
import { spawn } from "node:child_process";

const isWindows = process.platform === "win32";
const npm = isWindows ? "npm.cmd" : "npm";
const openBrowser = process.argv.includes("--open");

const serverPort = Number(process.env.PORT ?? 8787);
const serverUrl = (process.env.ALLOY_SERVER_URL ?? `http://127.0.0.1:${serverPort}`).replace(/\/$/, "");

const processes = [];
let shuttingDown = false;

function prefixer(name, color) {
  return (chunk) => {
    const text = chunk.toString();
    for (const line of text.split(/\r?\n/)) {
      if (line.length === 0) continue;
      process.stdout.write(`${color}[${name}]\x1b[0m ${line}\n`);
    }
  };
}

function start(name, color, command, args, extraEnv = {}) {
  const child = spawn(command, args, {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...extraEnv },
    shell: isWindows
  });
  child.stdout.on("data", prefixer(name, color));
  child.stderr.on("data", prefixer(name, color));
  child.on("exit", (code) => {
    if (shuttingDown) return;
    console.log(`\x1b[33m[dev-all]\x1b[0m ${name} exited with code ${code ?? 0}; stopping the other process.`);
    shutdown(code ?? 0);
  });
  processes.push(child);
  return child;
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of processes) {
    if (!child.killed) child.kill("SIGTERM");
  }
  setTimeout(() => process.exit(code), 250);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

async function waitForBackend(timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (!shuttingDown && Date.now() < deadline) {
    try {
      const response = await fetch(`${serverUrl}/api/health`, {
        cache: "no-store",
        signal: AbortSignal.timeout(1_000)
      });
      if (response.ok) return true;
    } catch {
      // The server is still compiling or has not bound its port yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

async function main() {
  console.log(`\x1b[36m[dev-all]\x1b[0m server → ${serverUrl}`);
  start("server", "\x1b[35m", npm, ["run", "server"], {
    // Vite is the public listener in development; the game server only needs
    // loopback and avoiding 0.0.0.0 side-steps local firewall prompts.
    HOST: process.env.HOST ?? "127.0.0.1"
  });

  const ready = await waitForBackend();
  if (shuttingDown) return;
  if (!ready) {
    console.warn(
      "\x1b[33m[dev-all]\x1b[0m match server did not answer /api/health; starting the client anyway so skirmish remains playable."
    );
  }

  console.log("\x1b[36m[dev-all]\x1b[0m client → http://localhost:5173");
  start("client", "\x1b[36m", npm, ["run", "dev", ...(openBrowser ? ["--", "--open"] : [])], {
    ALLOY_SERVER_URL: serverUrl
  });
}

main().catch((error) => {
  console.error("\x1b[31m[dev-all]\x1b[0m failed:", error);
  shutdown(1);
});
