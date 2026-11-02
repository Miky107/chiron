import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import AjvMod from "ajv/dist/2020.js";

type AjvCtor = new (o: object) => { compile(s: object): ((d: unknown) => boolean) & { errors?: unknown } };
const Ajv = ((AjvMod as unknown as { default?: AjvCtor }).default ?? AjvMod) as unknown as AjvCtor;
import { describe, expect, it } from "vitest";

const rd = (p: string) => JSON.parse(fs.readFileSync(p, "utf8"));
const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const FORBIDDEN = /\b(atlas|mnemo|aporia|knowledge)\b|ATLAS_VAULT|\/Users\/|\/home\//i;

describe("packaging", () => {
  it("manifests validate against the vendored Agent Plugins schemas", () => {
    const ajv = new Ajv({ strict: false });
    const plugin = ajv.compile(rd("schemas/agent-plugins/plugin.schema.json"));
    const mcp = ajv.compile(rd("schemas/agent-plugins/mcp.schema.json"));
    expect(plugin(rd("plugin.json")), JSON.stringify(plugin.errors)).toBe(true);
    expect(mcp(rd("mcp.json")), JSON.stringify(mcp.errors)).toBe(true);
    expect(JSON.stringify(rd("mcp.json"))).not.toContain('"cwd"');
    expect(rd("mcp.json").mcpServers.chiron.args[0]).toContain("${PLUGIN_ROOT}");
    expect(rd(".mcp.json").mcpServers.chiron.args[0]).toContain("${CLAUDE_PLUGIN_ROOT}");
  });
  it("versions agree", () => {
    const v = rd("package.json").version;
    expect(rd("plugin.json").version).toBe(v);
    expect(rd(".claude-plugin/plugin.json").version).toBe(v);
  });
  it("root catalog points at the generated marketplace branch", () => {
    const c = rd(".claude-plugin/marketplace.json");
    const e = c.plugins[0];
    expect(e.name).toBe(rd("plugin.json").name);
    expect(e.source).toEqual({ source: "git-subdir", url: "miguelcsx/chiron", path: "plugins/chiron", ref: "marketplace" });
  });
  it("release gate accepts only the matching tag", () => {
    const v = rd("package.json").version;
    const gate = (ref?: string) => {
      const env: Record<string, string> = { PATH: process.env.PATH ?? "" };
      if (ref) env.GITHUB_REF = ref;
      try { execFileSync(process.execPath, ["scripts/check-release.mjs"], { env, stdio: "pipe" }); return true; } catch { return false; }
    };
    expect(gate(`refs/tags/v${v}`)).toBe(true);
    expect(gate(`refs/tags/v${v}1`)).toBe(false);
    expect(gate("refs/heads/main")).toBe(false);
    expect(gate()).toBe(false);
  });
  it("every skill has frontmatter naming itself", () => {
    for (const d of fs.readdirSync("skills")) {
      const t = fs.readFileSync(`skills/${d}/SKILL.md`, "utf8");
      expect(t).toMatch(new RegExp(`^---\\nname: ${d}\\ndescription: .+\\n---`));
    }
  });
  it("runs alone: shipped content names no other plugin, project or personal path", () => {
    const files = ["plugin.json", "mcp.json", ".mcp.json", "package.json", ".claude-plugin/plugin.json", ...walk("skills"), ...walk("agents"), ...walk("src")];
    for (const f of files) expect(fs.readFileSync(f, "utf8"), f).not.toMatch(FORBIDDEN);
  });
  it("src never spawns processes or evals", () => {
    for (const f of walk("src")) expect(fs.readFileSync(f, "utf8"), f).not.toMatch(/child_process|\beval\(|new Function\(/);
  });
  it("bundles run from an empty directory (no runtime node_modules)", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "chiron-bundle-"));
    fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
    fs.copyFileSync("cli/chiron.js", path.join(tmp, "chiron.js"));
    const out = execFileSync(process.execPath, [path.join(tmp, "chiron.js"), "tools"], { cwd: tmp }).toString();
    expect(JSON.parse(out).data.length).toBeGreaterThan(10);
    expect(execFileSync(process.execPath, [path.join(tmp, "chiron.js"), "--version"], { cwd: tmp }).toString().trim()).toBe(rd("package.json").version);
  });
});
