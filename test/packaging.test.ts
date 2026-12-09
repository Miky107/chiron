import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import AjvMod from "ajv/dist/2020.js";

type AjvCtor = new (o: object) => { compile(s: object): ((d: unknown) => boolean) & { errors?: unknown } };
const Ajv = ((AjvMod as unknown as { default?: AjvCtor }).default ?? AjvMod) as unknown as AjvCtor;
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

const rd = (p: string) => JSON.parse(fs.readFileSync(p, "utf8"));
const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const FORBIDDEN = /\b(atlas|mnemo|aporia|knowledge)\b|ATLAS_VAULT|\/Users\/|\/home\//i;

describe("packaging", () => {
  it("the build writes the server's own initialize answer for the launcher's first start", () => {
    const [versions, rest] = fs.readFileSync("server/initialize.txt", "utf8").split("\n");
    expect(versions!.split(" ")[0]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const answer = JSON.parse(`{${rest}}`);
    expect(answer).toMatchObject({ capabilities: { tools: { listChanged: true } }, serverInfo: { name: "chiron", version: rd("package.json").version } });
    expect(answer.instructions).toMatch(/^Chiron: deliberate study of a subject over time\./);
  });
  it("the build writes the stdio server's tools/list answer, one line, for the same first start", () => {
    const text = fs.readFileSync("server/tools.json", "utf8");
    expect(text.trimEnd().split("\n")).toHaveLength(1);
    const { tools, nextCursor } = JSON.parse(text);
    expect(nextCursor).toBeUndefined();
    expect(tools.map((t: { name: string }) => t.name)).toContain("chiron_self_report");
    expect(tools.every((t: { inputSchema?: { type?: string } }) => t.inputSchema?.type === "object")).toBe(true);
  });
  it("manifests validate against the vendored Agent Plugins schemas", () => {
    const ajv = new Ajv({ strict: false });
    const plugin = ajv.compile(rd("schemas/agent-plugins/plugin.schema.json"));
    const mcp = ajv.compile(rd("schemas/agent-plugins/mcp.schema.json"));
    expect(plugin(rd("plugin.json")), JSON.stringify(plugin.errors)).toBe(true);
    expect(mcp(rd("mcp.json")), JSON.stringify(mcp.errors)).toBe(true);
    expect(JSON.stringify(rd("mcp.json"))).not.toContain('"cwd"');
    // Agent Plugins: a stdio command is bare or "./"-relative to the plugin root, and clients never expand
    // placeholders in it. The launcher, not whatever `node` comes first on PATH, picks and checks the runtime.
    expect(rd("mcp.json").mcpServers.chiron).toEqual({ type: "stdio", command: "./bin/chiron", args: ["mcp"] });
    // The checkout's own .mcp.json is for development: the launcher runs the freshly built server.
    expect(rd(".mcp.json").mcpServers.chiron).toEqual({ command: "./bin/chiron", args: ["mcp"] });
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
  it("every catalog and listing describes the same scope as docs/SCOPE.md", () => {
    const short = rd(".claude-plugin/marketplace.json").description;
    expect(short).toMatch(/^Deliberate study over time/);
    expect(rd("marketplace/.claude-plugin/marketplace.json").description).toBe(short);
    expect(rd(".claude-plugin/marketplace.json").plugins[0].description).toBe(short);
    const long = rd("plugin.json").description;
    expect(rd(".claude-plugin/plugin.json").description).toBe(long);
    const ui = rd("plugin.json").extensions["com.openai"].interface;
    expect(ui.shortDescription).toBe("Deliberate study over time");
    expect(ui.longDescription.startsWith(long.replace(" kept as YAML", " kept as readable YAML"))).toBe(true);
    expect(rd("package.json").description).toMatch(/^Deliberate study of a subject over time/);
  });
  it("Codex catalogs use only sources Codex resolves, with policy and category", () => {
    // Codex skips entries whose source is not local, url, git-subdir or npm (a github source is silently dropped).
    const root = rd(".agents/plugins/marketplace.json").plugins[0];
    expect(root.source).toEqual({ source: "git-subdir", url: "https://github.com/miguelcsx/chiron.git", path: "./plugins/chiron", ref: "marketplace" });
    const branch = rd("marketplace/.agents/plugins/marketplace.json").plugins[0];
    expect(branch.source).toEqual({ source: "local", path: "./plugins/chiron" });
    for (const e of [root, branch]) {
      expect(e.name).toBe(rd("plugin.json").name);
      expect(e.policy).toEqual({ installation: "AVAILABLE", authentication: "ON_INSTALL" });
      expect(e.category).toBe("Education");
    }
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
  const SKILLS = fs.readdirSync("skills").filter((d) => !d.startsWith("_")).sort();
  it("ships exactly the six intent-owning skills, each with a short third-person description of its purpose and its non-goals, with no quoted example phrases", () => {
    expect(SKILLS).toEqual(["chiron-assess", "chiron-learn", "chiron-plan", "chiron-practice", "chiron-review", "chiron-start"]);
    for (const d of SKILLS) {
      const t = fs.readFileSync(`skills/${d}/SKILL.md`, "utf8");
      const m = new RegExp(`^---\\nname: ${d}\\ndescription: "([^"\\n]+)"\\n---\\n`).exec(t);
      expect(m, d).not.toBeNull();
      expect(m![1]!.length, d).toBeGreaterThanOrEqual(200);
      expect(m![1]!.length, d).toBeLessThanOrEqual(400);
      expect(m![1]!, d).toMatch(/^[A-Z][a-z]+s[ ,]/);
      expect(m![1]!, d).toMatch(/\. Use (when|before) [^.:"]+\. Not for [^.:"]+\.$/);
      expect(m![1]!, d).not.toMatch(/(^|[\s(])'[^']+'/); // purpose only: no quoted example phrases, in any language
      expect(m![1]!, d).not.toMatch(/[^\x00-\x7f]/);
      expect(m![1]!.toLowerCase(), d).not.toContain("chiron");
    }
  });
  it("descriptions keep the scope: session close in chiron-start, reminders and plain coding left out", () => {
    const desc = (d: string) => /^description: "([^"\n]+)"$/m.exec(fs.readFileSync(`skills/${d}/SKILL.md`, "utf8"))![1]!;
    expect(desc("chiron-start")).toContain("Opens, resumes and closes a recorded study session");
    expect(desc("chiron-start")).toContain("ends a session and reports how it went");
    expect(desc("chiron-plan")).toContain("reminders, to-dos or work planning");
    expect(desc("chiron-learn")).toContain("one explanation now, quick lookups or coding questions");
    expect(desc("chiron-practice")).toContain("Not for quizzes or flashcards, nor for writing, fixing or reviewing real code");
    expect(desc("chiron-review")).toContain("Not for the user's personal notes or saved facts");
    expect(SKILLS.map(desc).join("").length).toBeLessThanOrEqual(2400);
  });
  it("the tutor contract is scoped to a study session", () => {
    expect(fs.readFileSync("skills/_shared/tutor-contract.md", "utf8")).toContain("holds only inside a Chiron study session");
  });
  it("every skill embeds the shared tutor contract and CLI fallback byte for byte, right after the frontmatter", () => {
    const shared = ["tutor-contract.md", "cli-fallback.md"].map((f) => fs.readFileSync(`skills/_shared/${f}`, "utf8").trim()).join("\n\n");
    for (const d of SKILLS) {
      const t = fs.readFileSync(`skills/${d}/SKILL.md`, "utf8");
      const body = t.slice(t.indexOf("\n---\n", 4) + 5);
      expect(body.startsWith("\n<!-- chiron:shared:begin"), d).toBe(true);
      const inner = body.slice(body.indexOf("-->\n") + 4, body.indexOf("\n<!-- chiron:shared:end -->"));
      expect(inner, d).toBe(shared);
      expect(t, d).toMatch(/\| Tool \| CLI \|/);
    }
    expect(fs.readFileSync("skills/_shared/tutor-contract.md", "utf8")).toContain("L4 bottom-out gives the answer");
  });
  it("the CLI fallback goes through the launcher, which runs without Node", () => {
    const fallback = fs.readFileSync("skills/_shared/cli-fallback.md", "utf8");
    expect(fallback).toContain("`<plugin root>/bin/chiron <command>");
    expect(fallback).not.toMatch(/\bnode\b|chiron\.js/);
  });
  it("agents name plugin-qualified MCP tools that exist; no tutor agent", () => {
    const names = new Set(JSON.parse(execFileSync(process.execPath, ["cli/chiron.js", "tools"]).toString()).data.map((t: { tool: string }) => t.tool));
    expect(fs.readdirSync("agents").sort()).toEqual(["assessor.md", "item-author.md"]);
    for (const a of fs.readdirSync("agents")) {
      const tools = /^tools: (.+)$/m.exec(fs.readFileSync(`agents/${a}`, "utf8"))![1]!.split(/,\s*/);
      for (const t of tools.filter((x) => x.startsWith("mcp__"))) {
        expect(t, a).toMatch(/^mcp__plugin_chiron_chiron__chiron_/);
        expect(names.has(t.replace("mcp__plugin_chiron_chiron__", "")), t).toBe(true);
      }
      expect(tools.some((x) => /chiron_(item_check|item_upsert)$/.test(x)), a).toBe(true);
    }
  });
  it("one static SessionStart hook that runs the bundled CLI", () => {
    const h = rd("hooks/hooks.json").hooks;
    expect(Object.keys(h)).toEqual(["SessionStart"]);
    expect(h.SessionStart[0].hooks[0].command).toBe('"${CLAUDE_PLUGIN_ROOT}"/bin/chiron hook session-start');
  });
  it("routing eval: each skill triggers; coding, reminders, notes and explanations do not; no case is tied to a human language", () => {
    const cases = fs.readdirSync("evals/routing").map((n) => ({ n, c: parseYaml(fs.readFileSync(`evals/routing/${n}/case.yaml`, "utf8")) as { name: string; tags: string[]; graders: { tool?: string; input_match?: string; max?: number }[]; context?: { scaffold_script?: string } } }));
    for (const { n, c } of cases) expect(c.name, n).toBe(n);
    for (const { n, c } of cases) expect(c.tags.filter((t) => ["en", "es"].includes(t)), n).toEqual([]);
    for (const d of SKILLS) {
      expect(cases.some(({ c }) => c.tags.includes("should-trigger") && c.graders.some((g) => g.tool === "Skill" && g.input_match?.includes(d))), d).toBe(true);
    }
    const neg = cases.filter(({ c }) => c.tags.includes("should-not-trigger"));
    expect(neg.length).toBeGreaterThanOrEqual(8);
    for (const { n, c } of neg) expect(c.graders.some((g) => g.tool === "Skill" && g.max === 0), n).toBe(true);
    expect(neg.some(({ c }) => c.context?.scaffold_script === "code-repo.sh")).toBe(true);
    expect(neg.some(({ n }) => n === "reminder")).toBe(true);
    // Every non-goal is covered; saved notes are also asked inside a code repository.
    for (const kind of ["code-test", "reminder", "saved-notes", "explain"]) expect(neg.some(({ n }) => n === kind), kind).toBe(true);
    expect(neg.some(({ n, c }) => n.startsWith("saved-notes") && c.context?.scaffold_script === "code-repo.sh")).toBe(true);
    expect(cases.some(({ n, c }) => n === "review-drill" && c.tags.includes("should-trigger"))).toBe(true);
  });
  it("no shipped agent-facing surface or eval prompt carries a human-language keyword list", () => {
    const files = ["plugin.json", ".claude-plugin/plugin.json", ".claude-plugin/marketplace.json", "marketplace/.claude-plugin/marketplace.json", "src/tools/instructions.ts", ...walk("skills"), ...walk("agents"), ...walk("hooks"), ...walk("evals")];
    for (const f of files) expect(fs.readFileSync(f, "utf8").replace(/Cárdenas/g, ""), f).not.toMatch(/[áéíóúñ¿¡]/);
  });
  it("onboarding points at the plan skill", () => {
    expect(rd("plugin.json").extensions["com.openai"].onboardingSkill).toBe("./skills/chiron-plan/SKILL.md");
  });
  it("no streaks anywhere the learner reads", () => {
    for (const f of [...walk("skills"), ...walk("agents"), "README.md"]) expect(fs.readFileSync(f, "utf8"), f).not.toMatch(/(?<!(?:no|never report) )\bstreaks?\b/i);
  });
  it("runs alone: shipped content names no other plugin, project or personal path", () => {
    const files = ["plugin.json", "mcp.json", ".mcp.json", "package.json", ".claude-plugin/plugin.json", ...walk("skills"), ...walk("agents"), ...walk("hooks"), ...walk("src"), "README.md"];
    for (const f of files) expect(fs.readFileSync(f, "utf8"), f).not.toMatch(FORBIDDEN);
  });
  it("listing icons exist; the PNG logo is a 512 px square", () => {
    const ui = rd("plugin.json").extensions["com.openai"].interface as Record<string, unknown>;
    const icons = ["composerIcon", "composerIconDark", "logo", "logoDark"].map((k) => ui[k] as string);
    for (const f of icons) expect(fs.existsSync(f), f).toBe(true);
    const png = fs.readFileSync(ui["logo"] as string);
    expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([512, 512]);
  });
  it("src never spawns processes or evals, except the session hook re-running its own CLI under a time budget", () => {
    const hook = path.join("src", "hook.ts");
    for (const f of walk("src")) {
      const text = fs.readFileSync(f, "utf8");
      expect(text, f).not.toMatch(/\beval\(|new Function\(/);
      if (f !== hook) expect(text, f).not.toMatch(/child_process/);
    }
    // The one exception runs this same Node binary (never a shell, git or learner code), so it can be killed when a
    // read stalls; the CLI passes it its own entry point and a fixed subcommand.
    const text = fs.readFileSync(hook, "utf8");
    expect(text.match(/import [^\n]*child_process[^\n]*/g)).toEqual(['import { spawn } from "node:child_process";']);
    expect(text.match(/\bspawn\w*\(/g)).toEqual(["spawn("]);
    expect(text).toMatch(/\bspawn\(process\.execPath, args, \{ stdio: \["ignore", "pipe", "ignore"\] \}\)/);
    expect(fs.readFileSync(path.join("src", "cli.ts"), "utf8").match(/sessionStartWithin\([^\n]*/g)).toEqual(['sessionStartWithin(selfArgs(["hook", "session-start-summary"], isStandalone(import.meta.url), process.argv[1]));']);
  });
  describe("bin/chiron launcher", () => {
    const sh = (env: Record<string, string>, args: string[]) => spawnSync("/bin/sh", [path.resolve("bin/chiron"), ...args], { env, encoding: "utf8" });
    const lines = (s: string) => s.trim().split("\n").filter(Boolean);
    it("is a stable POSIX sh script with the executable bit", () => {
      expect(fs.readFileSync("bin/chiron", "utf8").startsWith("#!/bin/sh\n")).toBe(true);
      expect(fs.statSync("bin/chiron").mode & 0o111).not.toBe(0);
    });
    it("prints exactly one stderr line when node is missing", () => {
      const r = sh({ PATH: fs.mkdtempSync(path.join(os.tmpdir(), "chiron-nonode-")) }, ["mcp"]);
      expect(r.status).toBe(1);
      expect(r.stdout).toBe("");
      expect(lines(r.stderr)).toHaveLength(1);
      expect(r.stderr).toMatch(/^chiron: .*Node\.js 22/);
    });
    it("prints exactly one stderr line when node is too old", () => {
      const bin = fs.mkdtempSync(path.join(os.tmpdir(), "chiron-oldnode-"));
      fs.writeFileSync(path.join(bin, "node"), "#!/bin/sh\necho v18.19.0\n", { mode: 0o755 });
      const r = sh({ PATH: `${bin}:/usr/bin:/bin` }, ["mcp"]);
      expect(r.status).toBe(1);
      expect(lines(r.stderr)).toEqual(["chiron: Node.js 22 or newer is required (found v18.19.0)"]);
    });
    it("under a hook, shows the reason as a JSON systemMessage and exits 0", () => {
      const r = sh({ PATH: fs.mkdtempSync(path.join(os.tmpdir(), "chiron-hooknonode-")) }, ["hook", "session-start"]);
      expect(r.status).toBe(0);
      expect(lines(r.stderr)).toHaveLength(1);
      expect(JSON.parse(r.stdout).systemMessage).toMatch(/^chiron: .*Node\.js 22/);
      const bin = fs.mkdtempSync(path.join(os.tmpdir(), "chiron-hookodd-"));
      fs.writeFileSync(path.join(bin, "node"), "#!/bin/sh\nprintf '%s\\n' 'v18\"x\\y'\n", { mode: 0o755 });
      const odd = sh({ PATH: `${bin}:/usr/bin:/bin` }, ["hook", "session-start"]);
      expect(JSON.parse(odd.stdout)).toEqual({ systemMessage: "chiron: cannot read the Node.js version from 'v18\"x\\y'" });
    });
    it("ignores a `hook` variable inherited from the environment", () => {
      const r = sh({ PATH: fs.mkdtempSync(path.join(os.tmpdir(), "chiron-hookenv-")), hook: "1" }, ["mcp"]);
      expect(r.status).toBe(1);
      expect(r.stdout).toBe("");
      expect(lines(r.stderr)).toHaveLength(1);
    });
    it("under a hook, a missing build is a systemMessage too", () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "chiron-hooknobuild-"));
      fs.mkdirSync(path.join(root, "bin"));
      fs.copyFileSync("bin/chiron", path.join(root, "bin", "chiron"));
      const r = spawnSync("/bin/sh", [path.join(root, "bin", "chiron"), "hook", "session-start"], { env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` }, encoding: "utf8" });
      expect(r.status).toBe(0);
      expect(JSON.parse(r.stdout).systemMessage).toMatch(/^chiron: .*missing .*cli\/chiron\.js \(reinstall the plugin/);
    });
    it("runs the CLI with the current node", () => {
      const r = sh({ PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` }, ["--version"]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout.trim()).toBe(rd("package.json").version);
    });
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
