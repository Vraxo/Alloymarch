import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * The coverage table that lands on a CI run summary.
 *
 * It has to agree with the gate: a summary that says "passed" while the gate
 * failed, or that quietly omits the scoped row, is worse than no summary at all.
 */

const ROOT = resolve(__dirname, "../..");
const SCRIPT = resolve(ROOT, "scripts/coverage-summary.mjs");

function coverageFile(covered: number, total: number) {
  const s: Record<string, number> = {};
  for (let index = 0; index < total; index += 1) s[index] = index < covered ? 1 : 0;
  return { s, f: { ...s }, b: { 0: [covered > 0 ? 1 : 0, covered > total / 2 ? 1 : 0] } };
}

/**
 * Render a report in a temporary directory. Writing to a scratch path matters:
 * under `npm run test:coverage` the real `coverage-json/` is being written by the
 * coverage provider at this very moment, and deleting it mid-run breaks the run.
 */
function render(report: Record<string, unknown> | null): string {
  const directory = mkdtempSync(join(tmpdir(), "cov-summary-"));
  const path = join(directory, "coverage-final.json");
  if (report) writeFileSync(path, JSON.stringify(report), "utf8");
  try {
    return execFileSync("node", [SCRIPT, path], { encoding: "utf8" });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe("coverage summary", () => {
  it("marks the gated scope and reports a pass", () => {
    const markdown = render({
      [`${ROOT}/src/game/match.ts`]: coverageFile(95, 100),
      [`${ROOT}/src/battle/render3d/battleScene.ts`]: coverageFile(50, 100)
    });
    expect(markdown).toContain("## Coverage");
    expect(markdown).toContain("**src/game (simulation)**");
    expect(markdown).toContain("95.0%");
    expect(markdown).toContain("**Gate passed:**");
  });

  it("says the gate failed when the simulation is below it", () => {
    const markdown = render({
      [`${ROOT}/src/game/match.ts`]: coverageFile(30, 100)
    });
    expect(markdown).toContain("**Gate failed:**");
    expect(markdown).toMatch(/statements 30\.0% < 85%/);
    // The failure must not be contradicted by a pass line elsewhere.
    expect(markdown).not.toContain("Gate passed");
  });

  it("says the gate could not be evaluated when the scope is absent", () => {
    const markdown = render({ [`${ROOT}/src/battle/hud.ts`]: coverageFile(10, 10) });
    expect(markdown).toContain("could not be evaluated");
    expect(markdown).not.toContain("Gate passed");
  });

  it("reports a missing report without failing the job", () => {
    // The coverage job uploads its summary with `if: always()`, so this path
    // runs precisely when the tests already failed. Failing again would hide the
    // real error.
    const markdown = render(null);
    expect(markdown).toContain("No report was produced");
  });
});
