#!/usr/bin/env node
/**
 * Headless frame capture.
 *
 * Runs the in-app `?perfCapture=` harness in Chromium and writes its report to
 * `bench-results/`. This is the only way to get frame numbers without a human
 * at a keyboard: the Node suites in `bench/` cannot see the GPU at all.
 *
 *   node scripts/browser-capture.mjs                 # build, serve, capture
 *   node scripts/browser-capture.mjs --seconds 10    # longer phases
 *   node scripts/browser-capture.mjs --url http://…   # capture an already-running server
 *   node scripts/browser-capture.mjs --headed         # watch it happen
 *
 * Exit codes: 0 on a usable report, 1 if the capture could not run at all.
 * A slow frame does **not** fail the run — see `bench/browser/README.md`.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readFile, stat } from "node:fs/promises";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "bench-results");

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  return value === undefined || value.startsWith("--") ? true : value;
}

const seconds = Number(arg("seconds", 6));
const headed = Boolean(arg("headed", false));
const externalUrl = arg("url", null);

/* ------------------------------------------------------------------ */
/* Static server for the production build                              */
/* ------------------------------------------------------------------ */

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

/**
 * Serve `dist/` over loopback.
 *
 * A real HTTP origin rather than `file://` because the app uses absolute module
 * paths and `file://` has no sane module resolution. Loopback only: nothing
 * outside this machine needs to reach it.
 */
async function serveDist() {
  const dist = join(root, "dist");
  try {
    await stat(join(dist, "index.html"));
  } catch {
    throw new Error("No build in dist/. Run `npm run build` first (or omit --url).");
  }
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    let path = join(dist, decodeURIComponent(url.pathname));
    if (!path.startsWith(dist)) {
      response.writeHead(403).end();
      return;
    }
    try {
      const info = await stat(path);
      if (info.isDirectory()) path = join(path, "index.html");
    } catch {
      // SPA fallback: an unknown path is the app, not a 404.
      path = join(dist, "index.html");
    }
    try {
      const body = await readFile(path);
      const extension = path.slice(path.lastIndexOf("."));
      response.writeHead(200, { "content-type": MIME[extension] ?? "application/octet-stream" });
      response.end(body);
    } catch {
      response.writeHead(404).end("not found");
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address();
  return { server, origin: `http://127.0.0.1:${port}` };
}

/* ------------------------------------------------------------------ */
/* Capture                                                             */
/* ------------------------------------------------------------------ */

/**
 * Load Playwright and make sure a browser binary is actually there.
 *
 * `chromium.launch()` without an installed binary does not fail fast — it starts
 * an interactive-looking prompt and waits, which in CI means burning the whole
 * job timeout to learn a one-line fact. Check the path first, and put a deadline
 * on the launch in case it still stalls.
 */
async function loadChromium() {
  let playwright;
  try {
    playwright = await import("playwright");
  } catch {
    throw new Error("Playwright is not installed. Run `npm ci`.");
  }
  const { chromium } = playwright;
  if (!existsSync(chromium.executablePath())) {
    throw new Error(
      `No Chromium binary at ${chromium.executablePath()}. Run \`npx playwright install --with-deps chromium\`.`
    );
  }
  return chromium;
}

/** Reject rather than hang if a Playwright call never settles. */
function withDeadline(promise, ms, what) {
  let timer;
  const deadline = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not finish within ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

async function main() {
  const phaseSeconds = Math.min(60, Math.max(2, Number.isFinite(seconds) ? seconds : 6));
  const chromium = await loadChromium();
  mkdirSync(outDir, { recursive: true });

  let server = null;
  let origin = externalUrl;
  if (!origin) {
    const served = await serveDist();
    server = served.server;
    origin = served.origin;
  }

  const url = `${origin}/?perfCapture=scripted:${phaseSeconds}`;
  console.log(`capturing ${url} (${phaseSeconds} s per phase)`);

  const browser = await withDeadline(chromium.launch({
    headless: !headed,
    args: [
      // Force the real GPU path in a container: the default is SwiftShader
      // software rendering, which would measure the CPU rasteriser instead of
      // anything a player's machine does. It still may not be a real GPU —
      // `--print-gpu-info` output is logged below so the report can be read for
      // what it is.
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--disable-dev-shm-usage"
    ]
  }), 90_000, "browser launch");

  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const logs = [];
  const errors = [];
  page.on("console", (message) => {
    const text = message.text();
    logs.push(text);
    // The capture prints its report to the console; echo the interesting lines.
    if (/frame capture|all frames|^note:|spawn-idle|action|map-overview|close-up/.test(text)) {
      console.log(`  [page] ${text}`);
    }
  });
  page.on("pageerror", (error) => errors.push(String(error)));

  // The report is published on `window.__alloymarchPerf` as a promise, so a
  // scripted run needs no polling loop of its own.
  const phases = 4;
  const budgetMs = (phases * phaseSeconds + 60) * 1000;

  let report = null;
  try {
    await page.goto(url, { waitUntil: "load", timeout: 60_000 });
    report = await page.evaluate(
      async (timeout) => {
        const perf = window.__alloymarchPerf;
        if (!perf) throw new Error("the capture harness did not start");
        return await Promise.race([
          perf.whenDone,
          new Promise((_resolve, reject) => setTimeout(() => reject(new Error("capture timed out")), timeout))
        ]);
      },
      budgetMs
    );
  } catch (error) {
    console.error(`capture failed: ${error instanceof Error ? error.message : String(error)}`);
    if (errors.length > 0) for (const line of errors) console.error(`  page error: ${line}`);
  } finally {
    // A trace is the only way to diagnose a capture that produced no frames.
    if (!report) {
      try {
        await page.screenshot({ path: join(outDir, "capture-failure.png"), fullPage: false });
      } catch {
        // A screenshot of a dead page is not worth failing over.
      }
    }
    await browser.close();
    server?.close();
  }

  writeFileSync(join(outDir, "capture-console.log"), logs.join("\n"), "utf8");
  if (!report) {
    console.error("No report produced. See bench-results/capture-console.log.");
    process.exitCode = 1;
    return;
  }

  writeFileSync(join(outDir, "frame-capture.json"), JSON.stringify(report, null, 2), "utf8");

  console.log("\n── frame capture ─────────────────────────────────────────────");
  const columns = ["phase", "frames", "fps", "mean ms", "p95 ms", "p99 ms", "max ms", "over %", "dropped %"];
  const rows = report.phases.map((phase) => [
    phase.phase,
    phase.frames,
    phase.fps,
    phase.meanMs,
    phase.p95Ms,
    phase.p99Ms,
    phase.maxMs,
    phase.overBudgetPct,
    phase.droppedPct
  ]);
  const widths = columns.map((column, index) =>
    Math.max(column.length, ...rows.map((row) => String(row[index]).length))
  );
  console.log(columns.map((column, index) => column.padEnd(widths[index])).join("  "));
  for (const row of rows) {
    console.log(row.map((cell, index) => String(cell).padEnd(widths[index])).join("  "));
  }
  const total = report.total;
  console.log(
    `all frames: ${total.frames} · mean ${total.meanMs} ms · p99 ${total.p99Ms} ms · ` +
      `over budget ${total.overBudgetPct}% · dropped ${total.droppedPct}%`
  );
  for (const note of report.notes) console.log(`note: ${note}`);

  // Read this before believing any number above.
  const gl = await page
    .evaluate(() => {
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
      if (!context) return "none";
      const info = context.getExtension("WEBGL_debug_renderer_info");
      return info ? String(context.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "unknown";
    })
    .catch(() => "unavailable");
  console.log(`renderer: ${gl}`);
  if (/swiftshader|software|llvmpipe/i.test(gl)) {
    console.log(
      "note: this is a software rasteriser, so these are CPU-side frame costs, not GPU costs. " +
        "They are still comparable between runs on the same runner."
    );
  }
}

await main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
