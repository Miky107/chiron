import * as fs from "node:fs";
import { VERSION } from "./core/version.js";
import { defaultRuntime } from "./runtime.js";
import { TOOLS, findTool, invoke } from "./tools/registry.js";

const short = (n: string) => n.replace(/^chiron_/, "").replace(/_/g, "-");

const HELP = `chiron ${VERSION} — evidence-based learning, practice and assessment records

Usage:
  chiron init [dir] --name <n> --objective <o>   create .chiron/ in an existing directory
  chiron <command> [--project <path|alias>] [--json '{...}' | --input file.json]
  chiron tools                                   list commands

Project: --project <path|alias>, otherwise the nearest .chiron/project.yaml above the
current directory. Chiron never creates a project implicitly and never runs submitted code.
Input is JSON from --json, --input <file>, or stdin when piped. Output is JSON:
{"ok":true,"data":…} or {"ok":false,"error":…}; exit code 1 on error.
Commands: ${TOOLS.map((t) => short(t.name)).join(", ")}, doctor`;

function out(o: unknown, code = 0): never {
  process.stdout.write(JSON.stringify(o, null, 2) + "\n");
  process.exit(code);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) out({ ok: false, error: { code: "INVALID_INPUT", message: `${name} needs a value` } }, 1);
  return v;
}

async function main(argv: string[]) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help") return void process.stdout.write(HELP + "\n");
  if (cmd === "--version" || cmd === "-v") return void process.stdout.write(VERSION + "\n");
  if (cmd === "tools") return out({ ok: true, data: TOOLS.map((t) => ({ command: short(t.name), tool: t.name, read_only: t.annotations.readOnlyHint, description: t.description })) });

  const rt = defaultRuntime("cli");
  let input: Record<string, unknown> = {};
  const inline = flag(rest, "--json");
  const file = flag(rest, "--input");
  try {
    if (inline) input = JSON.parse(inline);
    else if (file) input = JSON.parse(fs.readFileSync(file, "utf8"));
    else if (!process.stdin.isTTY && cmd !== "init") { const t = (await readStdin()).trim(); if (t) input = JSON.parse(t); }
  } catch (e) {
    out({ ok: false, error: { code: "INVALID_INPUT", message: `input is not valid JSON: ${(e as Error).message}` } }, 1);
  }

  let name: string;
  if (cmd === "init") {
    name = "chiron_project_init";
    const dir = rest[0] && !rest[0].startsWith("--") ? rest[0] : undefined;
    input = { ...input, project_root: flag(rest, "--project") ?? dir ?? input["project_root"] ?? rt.cwd, ...(flag(rest, "--name") ? { name: flag(rest, "--name") } : {}), ...(flag(rest, "--objective") ? { objective: flag(rest, "--objective") } : {}) };
  } else {
    name = cmd === "doctor" ? "chiron_project_status" : cmd.startsWith("chiron_") ? cmd : `chiron_${cmd.replace(/-/g, "_")}`;
    const sel = flag(rest, "--project");
    if (sel) {
      const asPath = sel.includes("/") || sel === "." || sel === "..";
      input = asPath ? { ...input, project_root: sel } : { ...input, project: sel };
    }
  }
  if (!findTool(name)) out({ ok: false, error: { code: "NOT_FOUND", message: `unknown command ${cmd}`, hint: "chiron tools" } }, 1);
  const res = await invoke(rt, name, input, { discover: true });
  out(res, res.ok ? 0 : 1);
}

main(process.argv.slice(2)).catch((e) => out({ ok: false, error: { code: "IO_ERROR", message: e instanceof Error ? e.message : String(e) } }, 1));
