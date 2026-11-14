// Assembles build/marketplace/: a self-contained, installable marketplace for Claude Code and Codex.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { isSemver } from "./release-version.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const rd = (p) => JSON.parse(readFileSync(join(root, p), "utf8"));
const pkg = rd("package.json");
const versions = {
  "package.json": pkg.version,
  "plugin.json": rd("plugin.json").version,
  ".claude-plugin/plugin.json": rd(".claude-plugin/plugin.json").version,
};
if (!isSemver(pkg.version)) {
  console.error(`package.json version ${pkg.version} is not a semantic version (MAJOR.MINOR.PATCH)`);
  process.exit(1);
}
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
for (const f of ["plugin.json", "mcp.json", "LICENSE", "README.md"]) {
  if (existsSync(join(root, f))) cpSync(join(root, f), join(plug, f));
}
execFileSync("node", [join(root, "scripts/embed-skills.mjs"), "--check"], { stdio: "inherit" });
for (const d of [".claude-plugin", "bin", "server", "cli", "skills", "agents", "hooks", "assets", "docs"]) {
  // skills/_shared is the embed source; every SKILL.md already carries it, so it does not ship. The checkout's
  // .claude-plugin/marketplace.json is the source repository's catalog, not part of the plugin: the branch's own
  // catalog (from marketplace/) lists the plugin by the relative path ./plugins/chiron.
  const filter = (src) => !src.includes(join("skills", "_shared")) && !src.endsWith(join(".claude-plugin", "marketplace.json"));
  if (existsSync(join(root, d))) cpSync(join(root, d), join(plug, d), { recursive: true, filter });
}
// The checkout's .mcp.json is for development; the plugin starts its server through the stable launcher.
writeFileSync(
  join(plug, ".mcp.json"),
  JSON.stringify({ mcpServers: { chiron: { command: "${CLAUDE_PLUGIN_ROOT}/bin/chiron", args: ["mcp"] } } }, null, 2) + "\n",
);
// Minimal package.json so ".js" files load as ES modules; no dependencies are needed at runtime.
writeFileSync(
  join(plug, "package.json"),
  JSON.stringify({ name: "chiron", version: pkg.version, type: "module", private: true, license: pkg.license }, null, 2) + "\n",
);
// The generated branch carries its own install notes; the catalogs are copied from marketplace/. The branch's catalog
// lists the plugin by a relative path, which a project's .claude/settings.json alone can install (an external source
// would need user settings).
const projectSettings = JSON.stringify(
  { extraKnownMarketplaces: { chiron: { source: { source: "github", repo: "miguelcsx/chiron", ref: "marketplace" } } }, enabledPlugins: { "chiron@chiron": true } },
  null,
  2,
);
writeFileSync(
  join(out, "README.md"),
  `# Chiron plugin marketplace

Generated from https://github.com/miguelcsx/chiron by CI. Do not edit by hand.

- Claude Code: \`claude plugin marketplace add miguelcsx/chiron@marketplace\`, then \`claude plugin install chiron@chiron\`.
  Or declare it in a project's \`.claude/settings.json\`; once the folder is trusted that file is enough (run
  \`/reload-plugins\`, or set \`CLAUDE_CODE_SYNC_PLUGIN_INSTALL=1\` for a \`claude -p\` run):

\`\`\`json
${projectSettings}
\`\`\`

- Codex: \`codex plugin marketplace add miguelcsx/chiron --ref marketplace\`, then \`codex plugin add chiron@chiron\`.
`,
);
const count = (d) => (existsSync(d) ? readdirSync(d).length : 0);
console.log(`marketplace assembled at ${out} (v${pkg.version}, ${readdirSync(join(plug, "skills")).filter((d) => !d.startsWith("_")).length} skills, ${count(join(plug, "agents"))} agents)`);
