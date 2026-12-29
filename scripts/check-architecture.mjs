#!/usr/bin/env node
/**
 * Architecture guard.
 *
 * Alloymarch has one rule that everything else depends on: the simulation is a
 * pure library. The browser, the AI and the authoritative server must all be
 * able to run the exact same `src/game` code. These checks keep host concerns
 * (DOM, Three.js, WebSockets, timers, filesystem) out of the simulation and
 * keep the server from depending on the presentation layer.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];

function filesIn(dir) {
  const out = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|mjs|js)$/.test(entry.name)) out.push(full);
    }
  };
  const start = join(root, dir);
  try {
    if (statSync(start).isDirectory()) walk(start);
  } catch {
    failures.push(`missing directory: ${dir}`);
  }
  return out;
}

function rel(file) {
  return relative(root, file).replaceAll("\\", "/");
}

function report(name, problems) {
  if (problems.length === 0) {
    console.log(`\x1b[32m✓\x1b[0m ${name}`);
    return;
  }
  console.log(`\x1b[31m✗\x1b[0m ${name}`);
  for (const problem of problems) failures.push(problem);
}

function scanFiles(files, rules) {
  const problems = [];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const rule of rules) {
      const match = rule.pattern.exec(source);
      if (match) {
        const line = source.slice(0, match.index).split("\n").length;
        problems.push(`${rel(file)}:${line} ${rule.message}`);
      }
    }
  }
  return problems;
}

function scan(dir, rules) {
  return scanFiles(filesIn(dir), rules);
}

/* 1. The simulation must be host-agnostic. */
report(
  "simulation is host-agnostic (src/game, src/content)",
  scan("src/game", [
    { pattern: /\bfrom\s+["']three["']/, message: "must not import Three.js" },
    { pattern: /\bfrom\s+["'][^"']*(battle|app|audio|onlineClient)[^"']*["']/, message: "must not import a host concern" },
    { pattern: /\bfrom\s+["']node:/, message: "must not import Node built-ins" },
    { pattern: /\bfrom\s+["']ws["']/, message: "must not import WebSockets" },
    { pattern: /\b(document|window|localStorage|sessionStorage)\b/, message: "must not touch browser globals" },
    { pattern: /\bMath\.random\s*\(/, message: "must use the seeded RNG, not Math.random" }
  ]).concat(
    scan("src/content", [
      { pattern: /\bfrom\s+["']three["']/, message: "must not import Three.js" },
      { pattern: /\bfrom\s+["'][^"']*(battle|app|audio|onlineClient)[^"']*["']/, message: "must not import a host concern" },
      { pattern: /\bMath\.random\s*\(/, message: "must not use Math.random" }
    ])
  )
);

/* 2. The engine layer is the floor of the browser build: pure, host-neutral and
 * importable by the simulation. Nothing may push a host concern down into it,
 * or the shared simulation stops being runnable on the server. */
report(
  "engine layer is host-neutral (src/engine)",
  scan("src/engine", [
    { pattern: /\bfrom\s+["']three["']/, message: "must not import Three.js" },
    { pattern: /\bfrom\s+["']node:/, message: "must not import Node built-ins" },
    { pattern: /\bfrom\s+["']ws["']/, message: "must not import WebSockets" },
    { pattern: /\bfrom\s+["'][^"']*(battle|app|audio|multiplayer|server|content|game)[^"']*["']/, message: "must not import a layer above it" },
    { pattern: /\b(document|window|localStorage|sessionStorage|requestAnimationFrame|performance\.now)\b/, message: "must not touch host globals" }
  ])
);

/* 3. The authoritative server reuses the simulation and never the renderer. */
report(
  "server depends on the simulation, not the presentation layer",
  scan("server", [
    { pattern: /\bfrom\s+["']three["']/, message: "must not import Three.js" },
    { pattern: /\bfrom\s+["'][^"']*src\/(battle|app|audio)[^"']*["']/, message: "must not import the browser layer" },
    { pattern: /\bfrom\s+["'][^"']*onlineClient[^"']*["']/, message: "must not import the browser WebSocket client" }
  ])
);

/* 4. The wire protocol is shared by browser and server, so it stays platform-free. */
report(
  "wire protocol is platform-free (src/multiplayer/protocol.ts)",
  scanFiles([join(root, "src/multiplayer/protocol.ts")], [
    { pattern: /\bfrom\s+["'](node:|three|ws["'])/, message: "protocol must not import platform modules" }
  ])
);

/* 5. Browser layers must not reach into the server. */
report(
  "browser layers do not import the server",
  scan("src", [
    { pattern: /\bfrom\s+["'][^"']*server\//, message: "must not import server modules" }
  ])
);

/* 5b. The app must not depend on the benchmark harness. */
report(
  "src does not import the benchmark harness",
  scan("src", [
    {
      pattern: /\bfrom\s+["'][^"']*\b(bench\/|\/bench\b)/,
      message: "must not import from bench/ — shared helpers belong in src"
    }
  ])
);

/*
 * 6. One simulation entry point, shared by every host.
 *
 * Two halves, because they moved apart on purpose: the server creates a match
 * in `matchServer`, and steps it in `roomTick`. The split exists so the
 * determinism suite can drive the exact room loop the server runs and compare
 * it against a bare `stepMatch` at the same tick. Checking both halves keeps
 * the original rule — nobody invents their own loop — while allowing the one
 * that is now testable to be a module of its own.
 */
const creators = ["src/battle/battleController.ts", "server/multiplayer/matchServer.ts", "scripts/simulate.ts"];
const steppers = ["src/battle/battleController.ts", "server/multiplayer/roomTick.ts", "scripts/simulate.ts"];

function requirePattern(files, pattern, what) {
  const missing = [];
  for (const file of files) {
    try {
      const source = readFileSync(join(root, file), "utf8");
      if (!pattern.test(source)) missing.push(`${file}: must ${what}`);
    } catch {
      missing.push(`${file}: missing`);
    }
  }
  return missing;
}

report("every host creates the shared match", requirePattern(creators, /\bcreateMatch\b/, "call createMatch"));
report("every stepper runs the shared tick", requirePattern(steppers, /\bstepMatch\b/, "call stepMatch"));

/* 6b. Tests may drive the server's room loop, but production must not depend on
 * anything under tests/. */
report(
  "no production code imports tests",
  scan(".", [{ pattern: /\bfrom\s+["'][^"']*(?:\.\.\/)+tests\//, message: "must not import a test file" }])
);


/* 7. Required project scripts exist. */
const scripts = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts ?? {};
const requiredScripts = [
  "dev", "server", "dev:all", "typecheck", "build", "start", "test", "test:multiplayer",
  "test:browser", "test:soak", "test:architecture"
];
report(
  "package scripts are intact",
  requiredScripts.filter((name) => !scripts[name]).map((name) => `package.json: missing script "${name}"`)
);

if (failures.length > 0) {
  console.error(`\n\x1b[31mArchitecture check failed with ${failures.length} problem(s):\x1b[0m`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log("\n\x1b[32mArchitecture check passed.\x1b[0m");
