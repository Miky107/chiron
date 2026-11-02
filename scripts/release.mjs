// Assembles build/marketplace/: a self-contained, installable marketplace for Claude Code and Codex.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const rd = (p) => JSON.parse(readFileSync(join(root, p), "utf8"));
const pkg = rd("package.json");
const versions = {
  "package.json": pkg.version,
  "plugin.json": rd("plugin.json").version,
  ".claude-plugin/plugin.json": rd(".claude-plugin/plugin.json").version,
};
const bad = Object.entries(versions).filter(([, v]) => v !== pkg.version);
if (bad.length) {
  console.error(`version mismatch (package.json=${pkg.version}): ${bad.map(([f, v]) => `${f}=${v}`).join(", ")}`);
  process.exit(1);
}

execFileSync("node", [join(root, "scripts/build.mjs")], { stdio: "inherit" });

const out = join(root, "build/marketplace");
const plug = join(out, "plugins/chiron");
rmSync(join(root, "build"), { recursive: true, force: true });
mkdirSync(plug, { recursive: true });

cpSync(join(root, "marketplace"), out, { recursive: true });
for (const f of ["plugin.json", "mcp.json", ".mcp.json", "LICENSE", "README.md"]) {
  if (existsSync(join(root, f))) cpSync(join(root, f), join(plug, f));
}
for (const d of [".claude-plugin", "server", "cli", "skills", "agents", "assets", "docs"]) {
  if (existsSync(join(root, d))) cpSync(join(root, d), join(plug, d), { recursive: true });
}
// Minimal package.json so ".js" files load as ES modules; no dependencies are needed at runtime.
writeFileSync(
  join(plug, "package.json"),
  JSON.stringify({ name: "chiron", version: pkg.version, type: "module", private: true, license: pkg.license }, null, 2) + "\n",
);
// The generated branch carries its own install notes; the catalogs are copied from marketplace/.
writeFileSync(
  join(out, "README.md"),
  `# Chiron plugin marketplace

Generated from https://github.com/miguelcsx/chiron by CI. Do not edit by hand.

- Claude Code: \`claude plugin marketplace add miguelcsx/chiron\`, then \`claude plugin install chiron@chiron\`.
- Codex: \`codex plugin marketplace add miguelcsx/chiron --ref marketplace\`, then \`codex plugin add chiron@chiron\`.
`,
);
const count = (d) => (existsSync(d) ? readdirSync(d).length : 0);
console.log(`marketplace assembled at ${out} (v${pkg.version}, ${count(join(plug, "skills"))} skills, ${count(join(plug, "agents"))} agents)`);
