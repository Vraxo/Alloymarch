import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * The coverage gate.
 *
 * This exists because `vitest --coverage`'s own `coverage.thresholds` does not
 * work in this setup: the threshold config is dropped before it reaches the
 * provider, so a threshold of 100% passes a suite at 22% and the run exits 0.
 * That was verified by setting an impossible threshold and watching it pass.
 *
 * The replacement is `scripts/check-coverage.mjs`, and these tests exercise it
 * against synthetic reports — including a failing one. A gate whose failure path
 * is never run is decoration, so the "below threshold" case is the point here.
 */

const ROOT = resolve(__dirname, "../..");
const SCRIPT = join(ROOT, "scripts/check-coverage.mjs");

/** A file record shaped like an istanbul/v8 `coverage-final.json` entry. */
function fileCoverage(covered: number, total: number, fnCovered = covered, fnTotal = total) {
  const s: Record<string, number> = {};
  for (let index = 0; index < total; index += 1) s[index] = index < covered ? 1 : 0;
  const f: Record<string, number> = {};
  for (let index = 0; index < fnTotal; index += 1) f[index] = index < fnCovered ? 1 : 0;
  // Branch coverage tracks statement coverage, so a passing fixture passes all
  // three gate keys and a failing one fails the key under test.
  const branches: number[] = [];
  for (let index = 0; index < total; index += 1) branches.push(index < covered ? 1 : 0);
  return { s, f, b: { 0: branches } };
}

function reportFor(simulation: ReturnType<typeof fileCoverage>, renderer = fileCoverage(10, 10)) {
  return {
    [`${ROOT}/src/game/match.ts`]: simulation,
    [`${ROOT}/src/battle/render3d/battleScene.ts`]: renderer
  };
}

function run(report: unknown, args: string[] = []): { code: number; output: string } {
  const dir = mkdtempSync(join(tmpdir(), "cov-gate-"));
  const path = join(dir, "coverage-final.json");
  writeFileSync(path, JSON.stringify(report));
  try {
    const output = execFileSync("node", [SCRIPT, "--from", path, ...args], { cwd: ROOT, encoding: "utf8" });
    return { code: 0, output };
  } catch (error) {
    const typed = error as { status?: number; stdout?: string; stderr?: string };
    return { code: typed.status ?? 0, output: String(typed.stdout ?? "") + String(typed.stderr ?? "") };
  }
}

describe("coverage gate", () => {
  it("passes when the simulation clears the bar", () => {
    const result = run(reportFor(fileCoverage(90, 100)));
    expect(result.code).toBe(0);
    expect(result.output).toContain("src/game (simulation)");
    expect(result.output).toContain("gate: PASS");
  });

  it("fails when the simulation drops below the bar", () => {
    // The case that makes the gate real. 40% is a module losing most of its
    // tests, not a refactor shaving a point.
    const result = run(reportFor(fileCoverage(40, 100)));
    expect(result.code).toBe(1);
    expect(result.output).toContain("gate: FAIL");
    expect(result.output).toMatch(/statements 40\.0% is below 85%/);
  });

  it("does not fail the build when asked to report only", () => {
    const result = run(reportFor(fileCoverage(40, 100)), ["--report"]);
    expect(result.code).toBe(0);
    // It still says what is wrong; it just does not stop the build.
    expect(result.output).toContain("gate: FAIL");
    expect(result.output).toContain("not failing the build");
  });

  it("gates the simulation, not the renderer", () => {
    // A barely-covered renderer must not fail the gate, and a fully covered one
    // must not rescue a badly covered simulation.
    const rendererHeavy = run(reportFor(fileCoverage(95, 100), fileCoverage(1, 100)));
    expect(rendererHeavy.code).toBe(0);

    const simulationThin = run(reportFor(fileCoverage(10, 100), fileCoverage(100, 100)));
    expect(simulationThin.code).toBe(1);
  });

  it("fails when there is no simulation coverage at all", () => {
    // A report with nothing matching the scope would otherwise divide by zero
    // and pass silently — the exact failure mode this script was written for.
    const result = run({ [`${ROOT}/src/battle/render3d/battleScene.ts`]: fileCoverage(5, 10) });
    expect(result.code).toBe(1);
    expect(result.output).toContain("cannot be evaluated");
  });

  it("fails when the report is missing", () => {
    let code = 0;
    try {
      execFileSync("node", [SCRIPT, "--from", "/nonexistent/coverage-final.json"], { cwd: ROOT, stdio: "pipe" });
    } catch (error) {
      code = (error as { status?: number }).status ?? 0;
    }
    expect(code).toBe(1);
  });
});

describe("coverage gate, clean checkout", () => {
  it("creates the report directory the provider assumes exists", () => {
    // Regression: the provider opens `<reportsDirectory>/.tmp/coverage-<n>.json`
    // without creating it, so the first run on a clean checkout died with ENOENT.
    // It only passed locally because the directory happened to exist already.
    const source = readFileSync(SCRIPT, "utf8");
    expect(source).toMatch(/rmSync\(reportsDirectory[\s\S]{0,400}mkdirSync\(join\(reportsDirectory, "\.tmp"\)/);
  });
});
