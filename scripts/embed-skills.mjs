// Embeds skills/_shared/*.md into every skills/<name>/SKILL.md, between markers right after the frontmatter, so
// each skill carries the tutor contract and the CLI fallback in its first screen (design §17.2).
// `node scripts/embed-skills.mjs` rewrites; `--check` exits 1 when any copy differs from the source.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const skills = join(root, "skills");
export const BEGIN = "<!-- chiron:shared:begin (generated from skills/_shared; edit there) -->";
export const END = "<!-- chiron:shared:end -->";
const shared = ["tutor-contract.md", "cli-fallback.md"].map((f) => readFileSync(join(skills, "_shared", f), "utf8").trim()).join("\n\n");
const block = `${BEGIN}\n${shared}\n${END}`;

const check = process.argv.includes("--check");
const stale = [];
for (const name of readdirSync(skills).filter((d) => !d.startsWith("_")).sort()) {
  const file = join(skills, name, "SKILL.md");
  const text = readFileSync(file, "utf8");
  const fm = /^---\n[\s\S]*?\n---\n/.exec(text);
  if (!fm) { console.error(`${name}: no frontmatter`); process.exit(1); }
  let body = text.slice(fm[0].length);
  const b = body.indexOf(BEGIN), e = body.indexOf(END);
  if (b >= 0 && e > b) body = body.slice(0, b) + body.slice(e + END.length);
  const next = `${fm[0]}\n${block}\n\n${body.replace(/^\s+/, "")}`;
  if (next !== text) {
    stale.push(name);
    if (!check) writeFileSync(file, next);
  }
}
if (check && stale.length) {
  console.error(`skills out of date with skills/_shared: ${stale.join(", ")}; run node scripts/embed-skills.mjs`);
  process.exit(1);
}
console.log(check ? "skills embed the shared contract" : `embedded shared contract${stale.length ? ` into ${stale.join(", ")}` : " (no changes)"}`);
