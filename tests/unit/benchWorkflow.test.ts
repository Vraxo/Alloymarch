import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * The CI half of the performance tooling.
 *
 * Benchmarks only earn their keep if they run somewhere a human is not holding a
 * keyboard, and the summaries only matter if they survive artifact expiry. These
 * pin the workflow's contract and the Markdown renderer's output without running
 * either in a browser.
 */

const ROOT = resolve(__dirname, "../..");
const WORKFLOW = join(ROOT, ".github/workflows/benchmarks.yml");
const SUMMARY = join(ROOT, "scripts/bench-summary.mjs");

describe("benchmarks workflow", () => {
  const text = readFileSync(WORKFLOW, "utf8");

  it("is informational and never gates a pull request on a number", () => {
    // Hand-dispatched, or opt-in with a label. Deliberately not `on: push`
    // (expensive) and not `pull_request: [opened, synchronize]` (noise).
    expect(text).toContain("workflow_dispatch:");
    expect(text).toContain("types: [labeled]");
    expect(text).not.toMatch(/^\s*push:/m);
    expect(text).not.toMatch(/synchronize/);
  });

  it("only starts from a pull request for the bench label", () => {
    expect(text).toContain("github.event.label.name == 'bench'");
    // Every job that can be started by the label checks it.
    const jobs = [...text.matchAll(/^ {2}(cpu|browser):$/gm)].map((match) => match[1]);
    expect(jobs).toEqual(["cpu", "browser"]);
    expect((text.match(/github\.event\.label\.name == 'bench'/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it("runs both halves and publishes both tables", () => {
    expect(text).toContain("npm run bench:json");
    expect(text).toContain("npm run build");
    expect(text).toContain("playwright install --with-deps chromium");
    expect(text).toContain("node scripts/browser-capture.mjs");
    // The summary page outlives the 30-day artifact.
    expect(text.match(/\$GITHUB_STEP_SUMMARY/g)).toHaveLength(2);
    expect(text).toContain("--kind cpu");
    expect(text).toContain("--kind browser");
  });

  it("keeps a trace of a failed capture", () => {
    // A capture that produced no frames is the one case worth debugging, so the
    // console log and the failure screenshot must be uploaded even on failure.
    expect(text).toContain("capture-console.log");
    expect(text).toContain("capture-failure.png");
    expect(text).toContain("if: always()");
  });

  it("exposes the capture as an npm script", () => {
    const scripts = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts;
    expect(scripts["bench:browser"]).toBe("node scripts/browser-capture.mjs");
    // Playwright is a dev dependency so `npm ci` provides the library; the
    // browser binary is installed separately by the workflow.
    const dev = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).devDependencies;
    expect(dev.playwright).toBeTruthy();
  });
});

describe("bench summary renderer", () => {
  function render(file: string, kind: string): string {
    return execFileSync("node", [SUMMARY, file, "--kind", kind], { cwd: ROOT, encoding: "utf8" });
  }

  it("renders a CPU run as a table with the slowest rows called out", () => {
    const dir = mkdtempSync(join(tmpdir(), "bench-"));
    const file = join(dir, "bench.json");
    writeFileSync(
      file,
      JSON.stringify({
        files: [
          {
            groups: [
              {
                fullName: "bench/sim.bench.ts > tick",
                benchmarks: [
                  { name: "fast thing", mean: 0.02, hz: 50000, p99: 0.04, rme: 1.2 },
                  { name: "slow thing", mean: 6.5, hz: 150, p99: 9, rme: 0.8 }
                ]
              }
            ]
          }
        ]
      })
    );
    const markdown = render(file, "cpu");
    expect(markdown).toContain("## CPU benchmarks (Node)");
    expect(markdown).toContain("| suite | benchmark | mean ms |");
    expect(markdown).toContain("slow thing");
    expect(markdown).toContain("### Slowest five");
    // The suite name is the group's short label, not the file path.
    expect(markdown).toContain("| tick |");
  });

  it("renders a capture with the runner caveat attached", () => {
    const dir = mkdtempSync(join(tmpdir(), "capture-"));
    const file = join(dir, "frame-capture.json");
    writeFileSync(
      file,
      JSON.stringify({
        durationSeconds: 24,
        budgetMs: 16.7,
        phases: [
          { phase: "action", frames: 360, fps: 60, meanMs: 9.8, p95Ms: 14.9, p99Ms: 19.2, maxMs: 24, overBudgetPct: 3.3, droppedPct: 1.1 }
        ],
        total: { frames: 360, meanMs: 9.8, p99Ms: 19.2, overBudgetPct: 3.3, droppedPct: 1.1 },
        notes: ["action: two hundred units ordered across the map."]
      })
    );
    const markdown = render(file, "browser");
    expect(markdown).toContain("## Frame capture (headless Chromium)");
    expect(markdown).toContain("| action | 360 | 60 |");
    // The most important line in the report: a runner has no GPU.
    expect(markdown).toContain("SwiftShader");
    expect(markdown).toContain("action: two hundred units ordered across the map.");
  });

  it("says plainly that no report was produced, rather than failing silently", () => {
    const dir = mkdtempSync(join(tmpdir(), "capture-fail-"));
    const file = join(dir, "frame-capture.json");
    writeFileSync(file, JSON.stringify({ error: "capture timed out" }));
    const markdown = render(file, "browser");
    expect(markdown).toContain("**No report was produced.**");
  });

  it("exits non-zero when there is no file to read", () => {
    expect(() => render("/nonexistent/bench.json", "cpu")).toThrow();
  });
});
