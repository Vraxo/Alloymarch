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
/**
 * Select the player's units the way a player does: drag a box around the base.
 *
 * The one thing here that a jsdom test cannot reach honestly is the raycast:
 * `input.test.ts` covers gestures thoroughly, but it stubs `scene.pick`, so
 * picking against real meshes with a real camera is never exercised. The test
 * presses `f` to centre on the player's own base and then drags a box around
 * it, which is both what a commander would do and far more forgiving than
 * trying to land a click on a unit that is thirty pixels tall.
 */
async function selectAroundBase(page: Page): Promise<{ single: boolean } | null> {
  const canvas = page.locator("canvas.battle-canvas");
  const box = await canvas.boundingBox();
  if (!box || box.width < 64 || box.height < 64) {
    note(`the battle canvas is not laid out (${box ? `${box.width}x${box.height}` : "no box"}): nothing can be clicked`);
    return null;
  }
  console.log(`  ok    battle canvas ${Math.round(box.width)}x${Math.round(box.height)} at ${Math.round(box.x)},${Math.round(box.y)}`);

  // Centre on the player's own base; starting units stand beside it.
  await page.keyboard.press("f");
  await page.waitForTimeout(400);

  const centre = { x: Math.round(box.width / 2), y: Math.round(box.height / 2) };
  const seen: string[] = [];

  for (const half of [140, 260, 420]) {
    const from = { x: Math.max(2, centre.x - half), y: Math.max(2, centre.y - Math.round(half * 0.8)) };
    const to = { x: Math.min(box.width - 2, centre.x + half), y: Math.min(box.height - 2, centre.y + Math.round(half * 0.8)) };
    const origin = { x: box.x, y: box.y };

    await page.mouse.move(origin.x + from.x, origin.y + from.y);
    await page.mouse.down();
    // Intermediate moves: a drag is a path, and a synthesised one that jumps
    // straight to the corner can be read as a click by the drag threshold.
    for (const t of [0.33, 0.66, 1]) {
      await page.mouse.move(origin.x + from.x + (to.x - from.x) * t, origin.y + from.y + (to.y - from.y) * t);
      await page.waitForTimeout(30);
    }
    await page.mouse.up();
    await page.waitForTimeout(200);

    if (!(await page.locator(".selection-health").isVisible())) {
      seen.push(`box ${half}: nothing`);
      continue;
    }
    const title = ((await page.textContent(".selection-title")) ?? "").trim();
    const body = (await page.textContent(".selection-body")) ?? "";
    seen.push(`box ${half}: ${title || "(untitled)"}`);
    const multi = /^\d+ SELECTED$/.test(title);
    // A unit is either the single selection (its detail lines name a role) or
    // part of a group (the composition names unit kinds).
    const hasUnit = /(Engineer|Combat|Aircraft)/.test(body) || (multi && /×\s*(Builder|Scout|Harvester|Tank|Rifleman|Gunner|Artillery|Bomber|Interceptor|Gunship|Rocket)/i.test(body));
    if (!hasUnit) continue;

    // Narrow to one unit if the box caught several, so the order line — which
    // only appears for a single selection — can be asserted.
    if (multi) {
      const counts = [...body.matchAll(/(\d+)×\s*([A-Za-z ]+)/g)];
      console.log(`  ok    box selected ${title} (${counts.map((m) => `${m[1]}×${m[2].trim()}`).join(", ")})`);
    }
    return { single: !multi };
  }

  note(`no unit was selected. Boxes tried: ${seen.join(" | ") || "none"}`);
  note(`diagnostics: ${JSON.stringify(await page.evaluate(() => {
    const at = document.elementFromPoint(Math.round(window.innerWidth / 2), Math.round(window.innerHeight / 2)) as HTMLElement | null;
    return {
      canvases: [...document.querySelectorAll("canvas")].map((entry) => ({
        cls: (entry as HTMLElement).className || "(none)",
        w: entry.clientWidth,
        h: entry.clientHeight
      })),
      atCentre: at ? `${at.tagName}.${at.className}` : "none",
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

    /* ---- 4. select units and give them an order, for real ---- */
    const selection = await selectAroundBase(page);
    check(selection !== null, "dragging a box on the battlefield selects the player's units");
    if (selection) {
      const title = ((await page.textContent(".selection-title")) ?? "").trim();
      check(title.length > 0 && title !== "NO SELECTION", `the selection panel names it (${title})`);
      const healthText = ((await page.textContent(".selection-health-text")) ?? "").trim();
      check(/\d+ \/ \d+ HP/.test(healthText), `the selection panel shows its health (${healthText})`);

      // Right-click the ground: select → command → order state, through the
      // same path a player uses. `input.test.ts` covers the command shape in
      // jsdom; this proves the same gesture works against a live scene.
      /*
       * A raw mouse click, not `locator.click`.
       *
       * The locator path waits for the element to be "stable" — two consecutive
       * frames with an unchanged box — and a canvas that is being redrawn at
       * 60 Hz under SwiftShader does not reliably give it that. The drag above
       * uses raw mouse input for the same reason, and raw input is what a
       * player's hardware produces anyway.
       */
      const box = (await page.locator("canvas.battle-canvas").boundingBox())!;
      await page.mouse.click(box.x + box.width * 0.7, box.y + box.height * 0.62, { button: "right" });
      await page.waitForTimeout(400);

      if (selection.single) {
        const ordered = await waitForText(page, ".selection-body", /Order: (move|attack)/);
        check(ordered !== null, "right-clicking the ground issues an order the HUD reports");
        if (ordered) {
          const orderLine = ordered.split("\n").find((line) => line.startsWith("Order:")) ?? "";
          console.log(`  ok    ${orderLine}`);
        }
      } else {
        // A group reports only its composition, not an order line. What can
        // still be proved is that the selection is real state rather than a
        // painted label: the control group counts what the HUD believes is
        // selected.
        console.log("  note  box caught several units; the order line is single-selection only");
      }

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

    /* ---- 6. the same battle, on a phone held sideways ---- */
    // Everything above ran at 1600x900. A phone is 780x360 of CSS pixels, and
    // that is where the HUD used to fall apart: a 244px minimap covering the
    // tactical picture and a pause menu whose bottom actions were clipped off
    // the screen. Resizing an already-running battle exercises exactly the
    // relayout a rotation triggers, and skips the menu screens on the way.
    await page.setViewportSize({ width: 780, height: 360 });
    await page.waitForTimeout(600);

    /*
     * No local `const rect = (…) => …` in here. `tsx` compiles this file with
     * esbuild's `keepNames`, which rewrites named function bindings to
     * `__name(…)` — a helper that exists in this process and not in the page,
     * so the evaluate dies with `ReferenceError: __name is not defined` on CI
     * and never locally. Straight-line expressions cross the boundary cleanly.
     */
    const phoneLayout = await page.evaluate(() => {
      const minimap = document.querySelector(".minimap-wrap")?.getBoundingClientRect();
      const menu = document.querySelector(".battle-menu-button")?.getBoundingClientRect();
      const credits = document.querySelector(".credits-block")?.getBoundingClientRect();
      return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        minimap: minimap
          ? {
              x: minimap.x,
              y: minimap.y,
              width: minimap.width,
              height: minimap.height,
              right: minimap.right,
              bottom: minimap.bottom
            }
          : null,
        menu: menu ? { x: menu.x, width: menu.width, height: menu.height } : null,
        credits: credits ? { left: credits.left, right: credits.right } : null
      };
    });

    check(phoneLayout.overflow <= 0, `the HUD fits a phone viewport (${phoneLayout.viewport.width}x${phoneLayout.viewport.height}, overflow ${phoneLayout.overflow}px)`);
    const minimap = phoneLayout.minimap;
    check(
      minimap !== null && minimap.right <= phoneLayout.viewport.width + 0.5 && minimap.width <= 140 && minimap.width >= 60,
      `the minimap stays in its corner and stays small (${minimap ? `${Math.round(minimap.width)}px, right edge ${Math.round(minimap.right)}` : "missing"})`
    );
    const menu = phoneLayout.menu;
    check(menu !== null && menu.width >= 40 && menu.height >= 36, `the pause button is thumb-sized (${menu ? `${Math.round(menu.width)}x${Math.round(menu.height)}` : "missing"})`);
    check(
      phoneLayout.credits !== null && minimap !== null && phoneLayout.credits.right <= minimap.x + 1,
      "the credit plate does not run under the minimap"
    );

    // The pause menu is the one overlay a player cannot do without: on a phone
    // its actions used to start below the bottom of the screen with no scroll.
    await page.locator(".battle-menu-button").click();
    await page.locator(".pause-panel").waitFor({ timeout: 5_000 });
    const pauseFit = await page.evaluate(() => {
      const panel = document.querySelector(".pause-panel") as HTMLElement | null;
      if (!panel) return null;
      panel.scrollTop = panel.scrollHeight;
      const box = panel.getBoundingClientRect();
      const buttons = Array.from(panel.querySelectorAll(".pause-actions button")) as HTMLElement[];
      const last = buttons[buttons.length - 1];
      const lastBox = last ? last.getBoundingClientRect() : null;
      return {
        fits: box.top >= -1 && box.bottom <= window.innerHeight + 1,
        lastInside: lastBox !== null && lastBox.top >= box.top - 1 && lastBox.bottom <= box.bottom + 1,
        label: last?.textContent?.trim() ?? ""
      };
    });
    check(pauseFit !== null && pauseFit.fits, "the pause menu fits a phone held sideways");
    check(pauseFit !== null && pauseFit.lastInside, `the last pause action can be reached (${pauseFit?.label ?? "none"})`);
    await page.locator(".pause-actions button", { hasText: /RESUME|RETURN TO BATTLE/ }).first().click();
    await page.locator(".pause-panel").waitFor({ state: "hidden", timeout: 5_000 });

    /* ---- 7. a phone can reach the battlefield at all ---- */
    /*
     * A fresh page in a phone-shaped, touch-emulating context: 780x360 of CSS
     * pixels with `(pointer: coarse)` matching, which is the branch the resize
     * above could not reach. The title screen is taller than that, and it used
     * to be clipped rather than scrolled, so the question is not whether the
     * menu looks tidy — it is whether a phone player can press anything.
     */
    //
    // The battle page is closed first. Two live WebGL contexts on SwiftShader —
    // a software rasteriser — starve each other, and the first load of the
    // second page timed out at 30 s for exactly that reason.
    await page.close();
    const phoneContext = await browser.newContext({
      viewport: { width: 780, height: 360 },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 2
    });
    const phonePage = await phoneContext.newPage();
    phonePage.on("pageerror", (error) => errors.push(String(error)));
    phonePage.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await phonePage.goto(origin, { waitUntil: "load", timeout: 60_000 });
    await phonePage.waitForSelector(".hero-title", { timeout: 30_000 });

    const home = await phonePage.evaluate(() => {
      const title = document.querySelector(".hero-title")?.getBoundingClientRect();
      const cards = Array.from(document.querySelectorAll(".home-actions button"));
      const first = cards[0]?.getBoundingClientRect();
      return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        title: title ? { top: title.top, bottom: title.bottom } : null,
        first: first ? { top: first.top, bottom: first.bottom, height: first.height } : null,
        cards: cards.length,
        coarse: window.matchMedia("(pointer: coarse)").matches
      };
    });

    check(home.coarse, "the phone context reports a coarse pointer");
    check(
      home.first !== null && home.first.height >= 44 && home.first.top >= -1 && home.first.bottom <= home.viewport.height + 1,
      `the first action is on-screen and thumb-sized (${home.first ? `${Math.round(home.first.height)}px` : "missing"})`
    );
    check(home.cards >= 3, `the title screen still offers its actions (${home.cards})`);

    // The rest of the list has to be *reachable*, not merely present: scroll
    // the menu to the bottom and the last action must come into view.
    const lastReachable = await phonePage.evaluate(() => {
      const screen = document.querySelector(".screen");
      if (!screen) return false;
      screen.scrollTop = screen.scrollHeight;
      const cards = Array.from(document.querySelectorAll(".home-actions button"));
      const last = cards[cards.length - 1]?.getBoundingClientRect();
      return last ? last.top >= -1 && last.bottom <= window.innerHeight + 1 : false;
    });
    check(lastReachable, "the last action can be scrolled into reach on a phone");
    await phonePage.close();
    await phoneContext.close();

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
