#!/usr/bin/env node
/**
 * Render a benchmark or capture artefact as Markdown.
 *
 *   node scripts/bench-summary.mjs bench-results/bench.json --kind cpu
 *   node scripts/bench-summary.mjs bench-results/frame-capture.json --kind browser
 *
 * Prints Markdown to stdout so a workflow can append it to `$GITHUB_STEP_SUMMARY`
 * (and a human can redirect it to a file). Exit code 1 only when the input is
 * missing or unreadable — a slow number is never an error.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

const args = process.argv.slice(2);
const file = args.find((value) => !value.startsWith("--"));
const kindIndex = args.indexOf("--kind");
const kind = kindIndex === -1 ? "cpu" : args[kindIndex + 1];

if (!file) {
  console.error("usage: bench-summary.mjs <results.json> --kind cpu|browser");
  process.exit(1);
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function table(headers, rows) {
  const lines = [`| ${headers.join(" | ")} |`, `| ${headers.map(() => "---").join(" | ")} |`];
  for (const row of rows) lines.push(`| ${row.join(" | ")} |`);
  return lines.join("\n");
}

function cpuSummary(data) {
  const groups = [];
  for (const fileRecord of data.files ?? []) {
    for (const group of fileRecord.groups ?? []) {
      groups.push({
        name: group.fullName ?? group.name ?? "",
        benchmarks: group.benchmarks ?? []
      });
    }
  }
  const rows = [];
  for (const group of groups) {
    const suite = group.name.split(">").pop()?.trim() ?? group.name;
    for (const benchmark of group.benchmarks) {
      rows.push([
        suite,
        benchmark.name,
        benchmark.mean.toFixed(3),
        benchmark.hz.toFixed(0),
        benchmark.p99 === undefined ? "—" : benchmark.p99.toFixed(3),
        benchmark.rme === undefined ? "—" : `${benchmark.rme.toFixed(1)}%`
      ]);
    }
  }
  const slowest = [...rows].sort((a, b) => Number(b[2]) - Number(a[2])).slice(0, 5);
  return [
    "## CPU benchmarks (Node)",
    "",
    "Wall-clock microbenchmarks with no GPU. Absolute numbers belong to this runner; the ratios are the useful part.",
    "",
    table(["suite", "benchmark", "mean ms", "hz", "p99 ms", "rme"], rows),
    "",
    "### Slowest five",
    "",
    table(["suite", "benchmark", "mean ms", "hz", "p99 ms", "rme"], slowest),
    ""
  ].join("\n");
}

function browserSummary(report) {
  if (!report || !Array.isArray(report.phases)) {
    return [
      "## Frame capture (headless Chromium)",
      "",
      "**No report was produced.** The capture did not run to completion — check the job log",
      "and `bench-results/capture-console.log` in the artifact.",
      ""
    ].join("\n");
  }
  const rows = report.phases.map((phase) => [
    phase.phase,
    phase.frames,
    phase.fps,
    phase.meanMs,
    phase.p95Ms,
    phase.p99Ms,
    phase.maxMs,
    `${phase.overBudgetPct}%`,
    `${phase.droppedPct}%`
  ]);
  const total = report.total ?? {};
  return [
    "## Frame capture (headless Chromium)",
    "",
    `Captured ${report.durationSeconds} s over ${report.phases.length} phases · budget ${report.budgetMs} ms per frame.`,
    "",
    table(
      ["phase", "frames", "fps", "mean ms", "p95 ms", "p99 ms", "max ms", "over budget", "dropped"],
      rows
    ),
    "",
    `**All frames:** ${total.frames} · mean ${total.meanMs} ms · p99 ${total.p99Ms} ms · ` +
      `over budget ${total.overBudgetPct}% · dropped ${total.droppedPct}%`,
    "",
    "> A CI runner has no GPU. Unless the job log reports a hardware renderer, these are SwiftShader",
    "> software-rasteriser numbers: CPU-side frame cost, comparable between runs on this runner, and",
    "> **not** what a player's machine will do. Use the in-app capture locally for a real number.",
    "",
    ...(report.notes ?? []).map((note) => `- ${note}`),
    ""
  ].join("\n");
}

const data = readJson(file);
if (data === null) {
  console.error(`could not read ${file}`);
  process.exit(1);
}

const markdown = kind === "browser" ? browserSummary(data) : cpuSummary(data);

// Also drop a copy next to the artefact, so the table survives the artifact
// expiring (30 days) as long as someone keeps the file.
try {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(join(dirname(file), "summary.md"), markdown, "utf8");
} catch {
  // A read-only checkout is not a reason to fail a report.
}

process.stdout.write(`${markdown}\n`);
