#!/usr/bin/env node
/**
 * Measure coverage and enforce one threshold.
 *
 *   node scripts/check-coverage.mjs            # report, and fail on the gate
 *   node scripts/check-coverage.mjs --report   # report only, never fail
 *
 * Why not `vitest --coverage`'s own thresholds?
 *
 * They do not work in this setup. The worker's coverage config is cut down to
 * `reportsDirectory`, `provider`, `enabled` and `htmlReporter` before it reaches
 * the provider, so `coverage.thresholds` is dropped without a word: a threshold
 * of 100% passes a suite at 22%, and the run exits 0. That was verified, not
 * assumed — an impossible threshold, a run with 0% coverage, exit code 0.
 *
 * A gate that cannot fail is worse than no gate, because it looks like one. So
 * the numbers are enforced here, from the JSON report, where the check is ours
 * and can be tested.
 *
 * The gate is deliberately scoped to `src/game`: that is the simulation, whose
 * bugs are unrecoverable in multiplayer. Gating the renderer on line coverage
 * would only encourage brittle jsdom mocks; see `bench/README.md` and
 * `docs/testing.md` for the reasoning.
 */
import { readFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const reportOnly = process.argv.includes("--report");
const reportsDirectory = join(root, "coverage-json");
/**
 * Test seam: point the script at an existing report so the threshold logic can
 * be exercised without a two-minute test run. Supplying one skips measuring,
 * because the caller already did.
 */
const reportOverride = (() => {
  const index = process.argv.indexOf("--from");
  return index === -1 ? null : process.argv[index + 1];
})();

/**
 * The one enforced gate.
 *
 * Baseline when it was added: 89.1% statements, 85.1% branches, 87.4%
 * functions across `src/game`. The numbers sit a few points below that so an
 * ordinary refactor does not turn the build red, while a genuine loss of
 * coverage — a whole module going untested — does.
 */
const GATE = {
  scope: "src/game/",
  label: "src/game (simulation)",
  statements: 85,
  branches: 80,
  functions: 80
};

/** Percentages, with a floor at zero for files that were never loaded. */
function percentages(fileCoverage) {
  const statementValues = Object.values(fileCoverage.s);
  const functionValues = Object.values(fileCoverage.f);
  const branchValues = Object.values(fileCoverage.b).flat();
  const ratio = (values) => (values.length === 0 ? 100 : (values.filter((value) => value > 0).length / values.length) * 100);
  return {
    statements: ratio(statementValues),
    functions: ratio(functionValues),
    branches: ratio(branchValues),
    blocks: statementValues.length
  };
}

function summarise(coverage, scope) {
  const totals = { statements: 0, functions: 0, branches: 0, blocks: 0 };
  let matched = 0;
  for (const [file, data] of Object.entries(coverage)) {
    const relative = file.replace(`${root}/`, "");
    if (scope && !relative.startsWith(scope)) continue;
    matched += 1;
    const values = percentages(data);
    totals.statements += values.statements * values.blocks;
    totals.functions += values.functions * Object.keys(data.f).length;
    totals.branches += values.branches * Object.values(data.b).flat().length;
    totals.blocks += values.blocks;
    totals.fnCount = (totals.fnCount ?? 0) + Object.keys(data.f).length;
    totals.brCount = (totals.brCount ?? 0) + Object.values(data.b).flat().length;
  }
  if (matched === 0 || totals.blocks === 0) return null;
  return {
    files: matched,
    statements: totals.statements / totals.blocks,
    functions: totals.functions / Math.max(1, totals.fnCount ?? 1),
    branches: totals.branches / Math.max(1, totals.brCount ?? 1)
  };
}

function run() {
  rmSync(reportsDirectory, { recursive: true, force: true });
  // The provider opens `reportsDirectory/.tmp/coverage-<n>.json` directly and
  // does not create either directory, so a clean run dies with ENOENT unless
  // both exist first. Vitest only creates them when the report is written whole.
  mkdirSync(join(reportsDirectory, ".tmp"), { recursive: true });
  execFileSync(
    "npx",
    ["vitest", "run", "--coverage", "--coverage.reporter=json", `--coverage.reportsDirectory=${reportsDirectory}`],
    { cwd: root, stdio: "inherit" }
  );
}

if (reportOverride) {
  // A report was supplied; skip measuring entirely.
} else try {
  // A dev dependency, so `npm ci` provides it. Installing it on demand would
  // make CI depend on the network at test time for no benefit.
  try {
    execFileSync("node", ["-e", "require.resolve('@vitest/coverage-v8')"], { cwd: root, stdio: "ignore" });
  } catch {
    console.error("missing @vitest/coverage-v8 — run `npm ci`");
    process.exit(1);
  }
  run();
} catch {
  console.error("the test run failed — coverage is not meaningful");
  process.exit(1);
}

const reportPath = reportOverride ?? join(reportsDirectory, "coverage-final.json");
if (!existsSync(reportPath)) {
  console.error(`no coverage report at ${reportPath}`);
  process.exit(1);
}
const coverage = JSON.parse(readFileSync(reportPath, "utf8"));

const fmt = (value) => `${value.toFixed(1)}%`;
const game = summarise(coverage, GATE.scope);
const all = summarise(coverage, null);

console.log("\n── coverage ──────────────────────────────────────────────────");
if (all) {
  console.log(`all measured:   statements ${fmt(all.statements)}  branches ${fmt(all.branches)}  functions ${fmt(all.functions)}`);
}
if (!game) {
  console.error(`no coverage for ${GATE.scope} — the gate cannot be evaluated`);
  process.exit(1);
}
console.log(
  `${GATE.label}: statements ${fmt(game.statements)}  branches ${fmt(game.branches)}  functions ${fmt(game.functions)}`
);
console.log(`gate: statements >= ${GATE.statements}  branches >= ${GATE.branches}  functions >= ${GATE.functions}`);

const failures = [];
for (const key of ["statements", "branches", "functions"]) {
  if (game[key] < GATE[key]) {
    failures.push(`${key} ${fmt(game[key])} is below ${GATE[key]}%`);
  }
}
if (failures.length === 0) {
  console.log("gate: PASS");
  console.log("──────────────────────────────────────────────────────────────");
  process.exit(0);
}

console.log(`gate: FAIL — ${failures.join("; ")}`);
console.log("──────────────────────────────────────────────────────────────");
if (reportOnly) {
  console.log("running with --report: not failing the build");
  process.exit(0);
}
process.exit(1);
