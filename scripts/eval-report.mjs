// Per-case report for `claude plugin eval` results: node scripts/eval-report.mjs <aggregate-result.json> [baseline.json]
// Prints one row per case (passed runs / runs, mean score) and the explanation of each failing grader, so a suite-level
// average never hides a case that fails every run. With a baseline, adds the change per case.
import { readFileSync } from "node:fs";

const load = (p) => JSON.parse(readFileSync(p, "utf8"));
const [cur, base] = process.argv.slice(2).map(load);
if (!cur) {
  console.error("usage: node scripts/eval-report.mjs <aggregate-result.json> [baseline-aggregate-result.json]");
  process.exit(2);
}

const runsOf = (c) => c.arms?.with ?? [];
const summary = (c) => {
  const runs = runsOf(c);
  const passed = runs.filter((r) => r.passed).length;
  const score = runs.length ? runs.reduce((s, r) => s + (r.score ?? 0), 0) / runs.length : 0;
  return { runs: runs.length, passed, score };
};
const failures = (c) => {
  const seen = new Map();
  const bump = (k) => seen.set(k, (seen.get(k) ?? 0) + 1);
  for (const r of runsOf(c)) {
    if (r.error) bump(`error: ${r.error}`);
    for (const g of r.graders ?? []) if (g.scored !== false && !g.passed) bump(`${g.name}: ${g.explanation}`);
  }
  return [...seen].map(([k, n]) => `${n}× ${k}`);
};
const baseBy = new Map((base?.cases ?? []).map((c) => [c.name, summary(c)]));
const group = (c) => (c.dir ?? "").split("/").slice(-2, -1)[0] ?? "";

const rows = [...cur.cases].sort((a, b) => group(a).localeCompare(group(b)) || summary(a).score - summary(b).score);
let last;
for (const c of rows) {
  if (group(c) !== last) console.log(`\n## ${(last = group(c)) || "cases"}`);
  const s = summary(c);
  const b = baseBy.get(c.name);
  const d = b ? s.passed - b.passed : 0;
  const delta = b ? `  (${d >= 0 ? "+" : ""}${d} vs baseline ${b.passed}/${b.runs})` : "";
  const mark = s.passed === s.runs ? "ok  " : s.passed === 0 ? "FAIL" : "flky";
  console.log(`${mark} ${String(s.passed).padStart(2)}/${s.runs}  ${s.score.toFixed(2)}  ${c.name}${delta}`);
  if (s.passed < s.runs) for (const f of failures(c)) console.log(`        ${f.slice(0, 220)}`);
}
const all = rows.map(summary).filter((s) => s.runs);
const full = all.filter((s) => s.passed === s.runs).length;
const zero = all.filter((s) => s.passed === 0).length;
console.log(`\n${rows.length} cases: ${full} pass every run, ${all.length - full - zero} flaky, ${zero} fail every run. Claude ${cur.claudeVersion ?? "?"}, $${(cur.costUsd ?? 0).toFixed(3)}.`);
