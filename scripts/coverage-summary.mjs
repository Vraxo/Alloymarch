#!/usr/bin/env node
/**
 * Render `coverage-json/coverage-final.json` as Markdown for a CI run summary.
 *
 *   node scripts/coverage-summary.mjs [path/to/coverage-final.json]
 *
 * Prints to stdout so a workflow can append it to `$GITHUB_STEP_SUMMARY`. Never
 * fails: a missing report produces a line saying so, because a job that already
 * failed on the gate should not also fail on its own reporting.
 *
 * An explicit path matters for the tests: they must not touch the real report
 * directory, which the coverage run is writing to at the same time.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const reportPath = process.argv[2] ?? join(root, "coverage-json/coverage-final.json");

/** The gate, mirrored from `scripts/check-coverage.mjs`. */
const GATE = { scope: "src/game/", label: "src/game", statements: 85, branches: 80, functions: 80 };

const SCOPES = [
  { label: "src/game (simulation)", prefix: "src/game/", gated: true },
  { label: "src/content", prefix: "src/content/" },
  { label: "src/battle", prefix: "src/battle/" },
  { label: "src/app", prefix: "src/app/" },
  { label: "src/perf", prefix: "src/perf/" },
  { label: "src/audio", prefix: "src/audio/" },
  { label: "src/multiplayer", prefix: "src/multiplayer/" },
  { label: "server", prefix: "server/" }
];

function percentages(data) {
  const ratio = (values) => (values.length === 0 ? null : (values.filter((value) => value > 0).length / values.length) * 100);
  return {
    statements: ratio(Object.values(data.s)),
    functions: ratio(Object.values(data.f)),
    branches: ratio(Object.values(data.b).flat())
  };
}

function aggregate(coverage, prefix) {
  const totals = { statements: 0, functions: 0, branches: 0, sN: 0, fN: 0, bN: 0 };
  for (const [file, data] of Object.entries(coverage)) {
    if (!file.replace(`${root}/`, "").startsWith(prefix)) continue;
    const s = Object.values(data.s);
    const f = Object.values(data.f);
    const b = Object.values(data.b).flat();
    totals.statements += s.filter((value) => value > 0).length;
    totals.functions += f.filter((value) => value > 0).length;
    totals.branches += b.filter((value) => value > 0).length;
    totals.sN += s.length;
    totals.fN += f.length;
    totals.bN += b.length;
  }
  if (totals.sN === 0) return null;
  const pct = (covered, total) => (total === 0 ? 100 : (covered / total) * 100);
  return {
    statements: pct(totals.statements, totals.sN),
    functions: pct(totals.functions, totals.fN),
    branches: pct(totals.branches, totals.bN)
  };
}

function format(value) {
  return value === null ? "—" : `${value.toFixed(1)}%`;
}

let coverage;
try {
  coverage = JSON.parse(readFileSync(reportPath, "utf8"));
} catch {
  process.stdout.write(
    "## Coverage\n\nNo report was produced (the test run did not get far enough to measure).\n"
  );
  process.exit(0);
}

const rows = [];
for (const scope of SCOPES) {
  const values = aggregate(coverage, scope.prefix);
  if (!values) continue;
  const flag = scope.gated ? "**" : "";
  rows.push(`| ${flag}${scope.label}${flag} | ${format(values.statements)} | ${format(values.branches)} | ${format(values.functions)} |`);
}

const game = aggregate(coverage, GATE.scope);
const failures = [];
if (game) {
  for (const key of ["statements", "branches", "functions"]) {
    if (game[key] < GATE[key]) failures.push(`${key} ${format(game[key])} < ${GATE[key]}%`);
  }
}

const lines = [
  "## Coverage",
  "",
  "| scope | statements | branches | functions |",
  "| --- | --- | --- | --- |",
  ...rows,
  "",
  game
    ? failures.length === 0
      ? `**Gate passed:** the simulation is above ${GATE.statements}% statements / ${GATE.branches}% branches / ${GATE.functions}% functions.`
      : `**Gate failed:** ${failures.join("; ")}.`
    : "**Gate could not be evaluated:** no coverage was measured for `src/game`.",
  "",
  "Only `src/game` is gated — a simulation bug is unrecoverable in multiplayer, while the renderer needs a GPU to test honestly. See `docs/testing.md`.",
  ""
];

process.stdout.write(`${lines.join("\n")}\n`);
