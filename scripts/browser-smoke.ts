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
import type { Page } from "playwright";
import { startGameServer } from "../server/index";

const argv = process.argv.slice(2);
function arg(name: string, fallback: string): string {
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? fallback : (argv[index + 1] ?? fallback);
}
const headed = argv.includes("--headed");
const lingerSeconds = Number(arg("seconds", "3"));

/**
 * Click around the middle of the screen until a *unit* is selected.
 *
 * This is the one thing in the battle layer that a jsdom test cannot reach
 * honestly: `input.test.ts` covers gestures thoroughly, but it stubs
 * `scene.pick`, so the raycast against real meshes with a real camera is never
 * exercised. Here the picking is real; the only concession is that the test
 * searches for a unit rather than assuming where the camera put one.
 *
 * Returns where the click landed, or null. A building counts as a miss: it has
 * no order line, so it cannot show that an order was issued.
 */
async function pickUnit(page: Page): Promise<{ x: number; y: number } | null> {
  const canvas = page.locator("canvas.battle-canvas");
  const box = await canvas.boundingBox();
  if (!box) {
    note("the battle canvas has no bounding box: nothing can be clicked");
    return null;
  }
  console.log(`  ok    battle canvas at ${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.width)}x${Math.round(box.height)}`);

  // Centre the camera on the player's own base: starting units stand beside it,
  // so the search can assume the base is the middle of the canvas.
  await page.keyboard.press("f");
  await page.waitForTimeout(400);

  const centre = { x: Math.round(box.width / 2), y: Math.round(box.height / 2) };
  const offsets: [number, number][] = [];
  for (const radius of [0, 60, 120, 200, 300]) {
    if (radius === 0) {
      offsets.push([0, 0]);
      continue;
    }
    for (let step = 0; step < 8; step += 1) {
      const angle = (step / 8) * Math.PI * 2;
      offsets.push([Math.round(Math.cos(angle) * radius), Math.round(Math.sin(angle) * radius)]);
    }
  }

  const seen: string[] = [];
  for (const [dx, dy] of offsets) {
    const point = { x: Math.max(2, Math.min(box.width - 2, centre.x + dx)), y: Math.max(2, Math.min(box.height - 2, centre.y + dy)) };
    await canvas.click({ position: point, force: false, timeout: 4000 });
    await page.waitForTimeout(90);
    if (!(await page.locator(".selection-health").isVisible())) continue;
    const body = (await page.textContent(".selection-body")) ?? "";
    const title = ((await page.textContent(".selection-title")) ?? "").trim();
    // A unit's detail lines name its role; a structure's say "Operational".
    if (/(Engineer|Combat|Aircraft)/.test(body)) return { x: dx, y: dy };
    if (seen.length < 6) seen.push(`${title || "(untitled)"} @${dx},${dy}`);
  }

  note(`nothing selected as a unit. Clicks found: ${seen.join(" | ") || "nothing at all"}`);
  note(`diagnostics: ${JSON.stringify(await page.evaluate(() => {
    const cx = Math.round(window.innerWidth / 2);
    const cy = Math.round(window.innerHeight / 2);
    const at = document.elementFromPoint(cx, cy) as HTMLElement | null;
    return {
      canvases: [...document.querySelectorAll("canvas")].map((entry) => ({
        cls: (entry as HTMLElement).className || "(none)",
        w: entry.clientWidth,
        h: entry.clientHeight
      })),
      atCentre: at ? `${at.tagName}.${at.className}` : "none",
      active: document.activeElement ? document.activeElement.tagName : "none",
      ui: (document.querySelector(".battle-ui") as HTMLElement | null)?.className ?? "missing",
      title: (document.querySelector(".selection-title") as HTMLElement | null)?.textContent ?? "missing"
    };
  }))}`);
  return null;
}

/** Poll a locator's text until it matches, or give up. */
async function waitForText(page: Page, selector: string, pattern: RegExp, timeoutMs = 4000): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  let text = "";
  while (Date.now() < deadline) {
    text = (await page.textContent(selector)) ?? "";
    if (pattern.test(text)) return text;
    await page.waitForTimeout(100);
  }
  return null;
}

const failures: string[] = [];

/**
 * Report through a GitHub annotation as well as the log.
 *
 * A failed job's log lives on a blob host that some environments cannot reach;
 * annotations are served by the API and land on the pull request. When this
 * fails in CI, the reason should not be locked in a file nobody can open.
 */
function note(message: string): void {
  console.log(message);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=Browser smoke::${message.replaceAll("\n", " ")}`);
}

function check(condition: boolean, what: string): void {
  if (condition) {
    console.log(`  ok    ${what}`);
    return;
  }
  note(`FAIL  ${what}`);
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

    /* ---- 4. select a unit and give it an order, for real ---- */
    const picked = await pickUnit(page);
    check(picked !== null, "clicking the battlefield selects a unit");
    if (picked) {
      const title = ((await page.textContent(".selection-title")) ?? "").trim();
      check(title.length > 0 && title !== "NO SELECTION", `the selection panel names it (${title})`);
      const healthText = ((await page.textContent(".selection-health-text")) ?? "").trim();
      check(/\d+ \/ \d+ HP/.test(healthText), `the selection panel shows its health (${healthText})`);

      // Whatever it was doing, record it: a builder that assigned itself a job
      // on spawn is normal, and the assertion below is about the order that
      // follows the click, not about idleness.
      const before = (await page.textContent(".selection-body")) ?? "";
      const beforeOrder = before.split("\n").find((line) => line.startsWith("Order:")) ?? "no order";
      console.log(`  ok    it was doing: ${beforeOrder}`);

      // Right-click the ground: select → command → order state, through the
      // same path a player uses. `input.test.ts` covers the command shape in
      // jsdom; this proves the same gesture works against a live scene.
      const canvas = page.locator("canvas.battle-canvas");
      await canvas.click({ position: { x: 260 + picked.x, y: 120 + picked.y }, button: "right", timeout: 4000 });
      const ordered = await waitForText(page, ".selection-body", /Order: (move|attack)/);
      check(ordered !== null, "right-clicking the ground issues an order the HUD reports");
      if (ordered) {
        const orderLine = ordered.split("\n").find((line) => line.startsWith("Order:")) ?? "";
        console.log(`  ok    ${orderLine}`);
      }

      // A control group proves the selection is real state, not a painted
      // label: the toast counts the units the HUD believes are selected.
      await page.keyboard.press("Control+1");
      const toast = await waitForText(page, ".toast", /Group 1 assigned \((\d+) units?\)/);
      check(toast !== null, "the selection can be bound to a control group");
      if (toast) {
        const count = Number(/assigned \((\d+)/.exec(toast)?.[1] ?? 0);
        check(count > 0, `the control group holds ${count} unit(s)`);
      }
    }

    /* ---- 5. the pause menu, which is pure DOM over a live match ---- */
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
    for (const error of errors.slice(0, 10)) {
      console.error(`  ! ${error}`);
      note(`page error: ${error.slice(0, 300)}`);
    }
    process.exit(1);
  }
  console.log("\nbrowser smoke passed");
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  note(`browser smoke could not run: ${message}`);
  process.exit(1);
});
