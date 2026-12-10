/**
 * Browser smoke test.
 *
 *   npm run build && npx tsx scripts/browser-smoke.ts
 *   npx tsx scripts/browser-smoke.ts --headed     # watch it happen
 *   npx tsx scripts/browser-smoke.ts --seconds 8  # linger in the battle longer
 *
 * The unit suite runs in Node and jsdom, and the honest coverage ceiling of the
 * battle layer is around 70% because a GPU and a real pointer are not mocks:
 * `battleScene.ts`, `hud.ts`, `input.ts` and `battleController.ts` are the four
 * largest files in the project and the least directly tested. This closes that
 * gap from the other end — it does not try to assert what is drawn, it asserts
 * that the shipped bundle boots, that the screens wire up, that a skirmish
 * actually starts a renderer, and that the pause menu opens and closes. Those
 * are the failures a unit test cannot see: a broken import graph, a screen that
 * throws on mount, a WebGL context that never arrives.
 *
 * It runs against the real static handler in `server/index.ts` rather than
 * `vite preview`, so the thing under test is the thing that ships.
 *
 * Playwright's Chromium is not a dependency of `npm ci`: run
 *   npx playwright install --with-deps chromium
 * once. This script says so plainly instead of hanging on a prompt.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { startGameServer } from "../server/index";

const argv = process.argv.slice(2);
function arg(name: string, fallback: string): string {
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? fallback : (argv[index + 1] ?? fallback);
}
const headed = argv.includes("--headed");
const lingerSeconds = Number(arg("seconds", "3"));

const failures: string[] = [];
function check(condition: boolean, what: string): void {
  if (condition) {
    console.log(`  ok    ${what}`);
    return;
  }
  console.log(`  FAIL  ${what}`);
  failures.push(what);
}

async function loadPlaywright(): Promise<typeof import("playwright")> {
  try {
    return await import("playwright");
  } catch {
    throw new Error("playwright is not installed — run `npm ci`");
  }
}

async function main(): Promise<void> {
  const distDir = resolve(process.cwd(), "dist");
  if (!existsSync(resolve(distDir, "index.html"))) {
    throw new Error("no dist/index.html — run `npm run build` first");
  }

  const playwright = await loadPlaywright();
  const { chromium } = playwright;
  if (!existsSync(chromium.executablePath())) {
    throw new Error(
      `No Chromium binary at ${chromium.executablePath()}.\n` +
        "Run `npx playwright install --with-deps chromium`."
    );
  }

  const game = await startGameServer({ port: 0, host: "127.0.0.1", distDir, log: () => {} });
  const origin = `http://127.0.0.1:${game.port}`;
  console.log(`serving ${distDir} at ${origin}`);

  const browser = await chromium.launch({
    headless: !headed,
    args: [
      // Same reason as `scripts/browser-capture.mjs`: a container has no GPU,
      // so SwiftShader stands in. Without this the WebGL context is refused and
      // the battle screen never leaves its backdrop.
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--disable-dev-shm-usage"
    ]
  });

  const errors: string[] = [];
  const warnings: string[] = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
      if (message.type() === "warning") warnings.push(message.text());
    });

    /* ---- 1. the title screen ---- */
    // "load" rather than "networkidle": the attract skirmish keeps a request
    // in flight and a socket open, and networkidle would wait for quiet that
    // never comes.
    await page.goto(origin, { waitUntil: "load" });
    await page.waitForSelector(".hero-title", { timeout: 15_000 });
    check((await page.textContent(".hero-title"))?.trim() === "ALLOYMARCH", "title screen renders");
    check((await page.locator(".home-actions button").count()) >= 3, "title screen offers its actions");

    /* ---- 2. the skirmish setup ---- */
    await page.locator(".home-actions button").first().click();
    await page.waitForSelector(".setup-panel", { timeout: 10_000 });
    check((await page.locator(".map-card").count()) > 0, "setup lists battlefields");
    check((await page.locator(".difficulty-card").count()) === 3, "setup lists three AI ranks");

    /* ---- 3. deploy into a real battle ---- */
    await page.locator(".deploy").click();
    await page.waitForSelector("canvas", { timeout: 20_000 });
    await page.waitForSelector(".minimap", { timeout: 20_000 });
    check(await page.locator(".credits-block .resource-value").first().isVisible(), "HUD loads with the battle");

    // A WebGL context is the difference between "the DOM mounted" and "the
    // renderer came up", and it is exactly what jsdom cannot tell us.
    const webgl = await page.evaluate(() => {
      for (const canvas of Array.from(document.querySelectorAll("canvas"))) {
        const context = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
        if (context) return true;
      }
      return false;
    });
    check(webgl, "the renderer obtained a WebGL context");

    // Let the simulation run. A page that throws on its first frames — a bad
    // shader, a null view state — shows up here and nowhere else.
    await page.waitForTimeout(Math.max(1, lingerSeconds) * 1000);
    check(errors.length === 0, `no console or page errors (${errors.length})`);

    /* ---- 4. the pause menu, which is pure DOM over a live match ---- */
    await page.keyboard.press("Escape");
    const pausePanel = page.locator(".pause-panel");
    await pausePanel.waitFor({ timeout: 5_000 });
    check(await pausePanel.isVisible(), "Escape opens the field pause menu");
    await page.locator(".pause-actions button", { hasText: /RESUME|RETURN TO BATTLE/ }).first().click();
    await page.locator(".pause-panel").waitFor({ state: "hidden", timeout: 5_000 });
    check(true, "resume closes it again");

    // Non-fatal: warnings are reported so a noisy release is visible, but the
    // bar for failing is an error.
    for (const warning of warnings.slice(0, 5)) console.log(`  warn  ${warning}`);
  } finally {
    await browser.close();
    await game.close();
  }

  if (failures.length > 0) {
    console.error(`\n${failures.length} browser check(s) failed:`);
    for (const failure of failures) console.error(`  - ${failure}`);
    for (const error of errors.slice(0, 10)) console.error(`  ! ${error}`);
    process.exit(1);
  }
  console.log("\nbrowser smoke passed");
}

main().catch((error) => {
  console.error(`browser smoke could not run: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
