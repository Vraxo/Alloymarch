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

console.log("\x1b[36m[dev-all]\x1b[0m client → http://localhost:5173");
console.log("\x1b[36m[dev-all]\x1b[0m server → http://localhost:8787 (ws://localhost:8787/ws)");

start("client", "\x1b[36m", npm, ["run", "dev", ...(openBrowser ? ["--", "--open"] : [])]);
start("server", "\x1b[35m", npm, ["run", "server"]);
