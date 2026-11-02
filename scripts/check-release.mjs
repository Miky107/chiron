// Publication gate: the tag being published must be exactly v<version>, and every manifest must carry that version.
import { readFileSync } from "node:fs";

const rd = (p) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), "utf8"));
const { version } = rd("package.json");
const ref = process.env.GITHUB_REF;
if (ref !== `refs/tags/v${version}`) {
  console.error(`publish ${version} only from refs/tags/v${version} (got ${ref ?? "no ref"})`);
  process.exit(1);
}
const bad = ["plugin.json", ".claude-plugin/plugin.json"].filter((f) => rd(f).version !== version);
if (bad.length) {
  console.error(`version mismatch with package.json (${version}): ${bad.join(", ")}`);
  process.exit(1);
}
console.log(`release identity verified: ${version}`);
