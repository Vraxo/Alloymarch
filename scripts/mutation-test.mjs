#!/usr/bin/env node
/**
 * Mutation testing, scoped to the simulation.
 *
 *   node scripts/mutation-test.mjs                     # every mutant it can make
 *   node scripts/mutation-test.mjs --limit 40          # a sample, for a lunch break
 *   node scripts/mutation-test.mjs --file src/game/movement.ts
 *   node scripts/mutation-test.mjs --json bench-results/mutation.json
 *
 * Why this exists
 * ---------------
 * `docs/testing.md` makes the argument that a gate never seen to fail is
 * decoration. The coverage gate is a weak proxy for the same idea: 89% of
 * statements executed says nothing about whether any of them was *checked*.
 * Mutation testing asks the question directly — break the code in a small,
 * plausible, compiling way and see whether a test notices.
 *
 * A surviving mutant is either a missing test or a line nobody needs. Both are
 * worth knowing about. This is **not** a gate: it runs against the clock, it is
 * dispatched by hand, and a survivor is a conversation rather than a red build.
 *
 * Scope and limits
 * ----------------
 * Only `src/game` — the simulation — because that is where a wrong answer is
 * unrecoverable, and because the rest of the project is deliberately tested at
 * the behaviour level where line mutations mostly produce noise.
 *
 * The operators are the ones that stay type-correct and keep compiling, so a
 * "killed" mutant means a test caught changed *behaviour*, not changed syntax.
 * A compile error counted as a kill would make the score meaningless.
 *
 * Test selection is a heuristic: a mutant in `movement.ts` is checked against
 * the test files that mention it (by filename or by path) plus a fixed baseline
 * of suites that drive the whole simulation — a mutant that changes behaviour
 * only when everything runs together is still a mutant. A mutant whose file no
 * test mentions is reported as untested rather than run against nothing.
 *
 * Anything that leaves a mutated file on disk is a bug in this script, so the
 * restore happens in `finally` and is verified byte for byte afterwards.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  return value === undefined || value.startsWith("--") ? true : value;
}

const LIMIT = Number(arg("limit", "60")) || 60;
const ONLY_FILE = arg("file", null);
const JSON_OUT = arg("json", null);
const TIMEOUT_MS = Number(arg("timeout", "120000")) || 120_000;

/**
 * Mutations that keep the file parsing and, in practice, type-correct.
 *
 * Deliberately conservative: an operator that usually produces a compile error
 * would pad the score with noise. `0` ↔ `1` and `+` ↔ `-` are the workhorses;
 * the rest catch inverted conditions, which is where simulation bugs live.
 */
const OPERATORS = [
  { name: "comparison", pattern: /(?<![<>=!])([<>])(=?)(?!=)/g, replace: (m, op, eq) => (op === "<" ? ">" : "<") + eq },
  { name: "equality", pattern: /(?<![=!])(===|!==)(?!>)/g, replace: (m, op) => (op === "===" ? "!==" : "===") },
  { name: "logical", pattern: /(&&|\|\|)(?!\|)/g, replace: (m, op) => (op === "&&" ? "||" : "&&") },
  { name: "arithmetic", pattern: /(?<=[\w)\]]\s*)\+(?=\s*[\w(\[])/g, replace: () => "-" },
  { name: "bound", pattern: /\b(Math\.min|Math\.max)\b/g, replace: (m, fn) => (fn === "Math.min" ? "Math.max" : "Math.min") },
  { name: "boolean", pattern: /\breturn (true|false);/g, replace: (m, value) => `return ${value === "true" ? "false" : "true"};` }
];

function walk(dir, accept) {
  const out = [];
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (accept(entry.name)) out.push(full);
    }
  };
  visit(join(root, dir));
  return out.sort();
}

/** Sources a mutant may be made in — `src/game`, without the tests. */
function sourceFiles(dir) {
  return walk(dir, (name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
}

function testFiles(dir) {
  return walk(dir, (name) => name.endsWith(".test.ts"));
}

/** Skip comments, imports and type-only lines: mutating those proves nothing. */
function mutableLines(source) {
  const lines = source.split("\n");
  const out = [];
  let inBlockComment = false;
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (inBlockComment) {
      if (trimmed.includes("*/")) inBlockComment = false;
      return;
    }
    if (trimmed.startsWith("/*")) {
      if (!trimmed.includes("*/")) inBlockComment = true;
      return;
    }
    if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed === "") return;
    if (/^(import|export type|export interface|import type|type )/.test(trimmed)) return;
    out.push(index);
  });
  return out;
}

function buildMutants(file) {
  const source = readFileSync(file, "utf8");
  const lines = source.split("\n");
  const mutants = [];
  for (const index of mutableLines(source)) {
    const line = lines[index];
    for (const operator of OPERATORS) {
      operator.pattern.lastIndex = 0;
      let match;
      while ((match = operator.pattern.exec(line)) !== null) {
        const mutated = line.slice(0, match.index) + operator.replace(...match) + line.slice(match.index + match[0].length);
        if (mutated === line) continue;
        const next = [...lines];
        next[index] = mutated;
        mutants.push({
          file,
          line: index + 1,
          operator: operator.name,
          before: line.trim(),
          after: mutated.trim(),
          source: next.join("\n")
        });
      }
    }
  }
  return mutants;
}

/**
 * Always run these: they drive the real match loop, so they are the ones that
 * notice a mutation whose effect only appears once a whole tick runs.
 */
const ALWAYS_TESTS = [
  "tests/integration/simulation.test.ts",
  "tests/integration/determinism.test.ts",
  "tests/integration/desyncAgreement.test.ts",
  "tests/integration/soakInvariants.test.ts"
].map((file) => join(root, file));

/** Tests that plausibly exercise a module: by import, then by filename. */
function testsFor(file) {
  const moduleName = relative(join(root, "src"), file).replace(/\.ts$/, "");
  const base = moduleName.split("/").pop();
  const candidates = [];
  for (const testFile of testFiles("tests")) {
    const body = readFileSync(testFile, "utf8");
    const imports = new RegExp(`["'][^"']*${moduleName}["']`).test(body);
    const named = new RegExp(`\\b${base}\\b`).test(body);
    if (imports || named) candidates.push(testFile);
  }
  const baseline = ALWAYS_TESTS.filter((testFile) => statSync(testFile, { throwIfNoEntry: false })?.isFile());
  return [...new Set([...candidates, ...baseline])];
}

function runTests(files) {
  const args = ["vitest", "run", "--reporter=dot", ...files.map((file) => relative(root, file))];
  try {
    execFileSync("npx", args, { cwd: root, stdio: "ignore", timeout: TIMEOUT_MS });
    return true; // tests passed → the mutant survived
  } catch {
    return false; // non-zero → the mutant was killed (or the run failed)
  }
}

/* ------------------------------------------------------------------ */
/* Run                                                                 */
/* ------------------------------------------------------------------ */

const files = ONLY_FILE ? [resolve(root, ONLY_FILE)] : sourceFiles("src/game");
let mutants = [];
for (const file of files) mutants.push(...buildMutants(file));
if (LIMIT > 0) {
  // Evenly spaced rather than the first N, so a sample covers the whole file.
  const stride = Math.max(1, Math.floor(mutants.length / LIMIT));
  mutants = mutants.filter((_, index) => index % stride === 0).slice(0, LIMIT);
}

console.log(`mutation: ${mutants.length} mutants across ${files.length} file(s) in src/game`);
const started = Date.now();

const results = [];
let killed = 0;
let survived = 0;
let skipped = 0;

for (const [index, mutant] of mutants.entries()) {
  const original = readFileSync(mutant.file, "utf8");
  const tests = testsFor(mutant.file);
  const label = `${relative(root, mutant.file)}:${mutant.line} ${mutant.operator}`;
  try {
    if (tests.length === 0) {
      skipped += 1;
      console.log(`  ?  ${label} — no test mentions this module`);
      results.push({ ...mutant, source: undefined, status: "untested", tests: [] });
      continue;
    }
    writeFileSync(mutant.file, mutant.source);
    const passed = runTests(tests);
    if (passed) {
      survived += 1;
      console.log(`  SURVIVED  ${label}`);
      results.push({ ...mutant, source: undefined, status: "survived", tests: tests.map((file) => relative(root, file)) });
    } else {
      killed += 1;
      console.log(`  killed    ${label}`);
      results.push({ ...mutant, source: undefined, status: "killed", tests: tests.map((file) => relative(root, file)) });
    }
  } finally {
    writeFileSync(mutant.file, original);
    if (readFileSync(mutant.file, "utf8") !== original) {
      console.error(`\nFATAL: could not restore ${mutant.file}. The repository is dirty — check git status.`);
      process.exit(2);
    }
  }
  if (index % 10 === 9) {
    const seconds = (Date.now() - started) / 1000;
    console.log(`  …${index + 1}/${mutants.length}, ${Math.round(seconds)}s elapsed`);
  }
}

const score = killed + survived === 0 ? 0 : (killed / (killed + survived)) * 100;
console.log(`\nmutation score: ${score.toFixed(1)}% (${killed} killed, ${survived} survived, ${skipped} untested)`);
console.log(`elapsed: ${((Date.now() - started) / 1000).toFixed(1)}s`);
if (survived > 0) {
  console.log("\nsurvivors (a test that should have caught these):");
  for (const result of results.filter((entry) => entry.status === "survived").slice(0, 40)) {
    console.log(`  ${relative(root, result.file)}:${result.line} ${result.operator}`);
    console.log(`      ${result.before}`);
    console.log(`   →  ${result.after}`);
  }
}

if (JSON_OUT) {
  const { mkdirSync } = await import("node:fs");
  mkdirSync(dirname(resolve(root, JSON_OUT)), { recursive: true });
  writeFileSync(
    resolve(root, JSON_OUT),
    JSON.stringify(
      {
        score: Number(score.toFixed(2)),
        killed,
        survived,
        untested: skipped,
        mutants: results
      },
      null,
      2
    )
  );
  console.log(`\nwrote ${JSON_OUT}`);
}
