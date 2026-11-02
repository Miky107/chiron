# Chiron

Evidence-based learning, practice and assessment for Claude Code, Codex and the terminal. Chiron works on its own, in any directory you choose, and needs no other plugin.

## Install (Claude Code)

```
/plugin marketplace add miguelcsx/chiron
/plugin install chiron --marketplace miguelcsx/chiron
```

## How it stores data

Everything lives as readable YAML in `.chiron/` inside a project directory **you** pick (`chiron init`). Your own files stay where they are: Chiron stores a pointer and a SHA-256, and keeps a read-only copy only when you opt in (`preserve`).

```
.chiron/
  project.yaml  competencies.yaml  audit.jsonl
  activities/ attempts/ assessments/ reviews/ rediscoveries/
  exports/ snapshots/ cache/        # cache/ is gitignored and rebuildable
```

Records are append-only: attempts and assessments are never overwritten. If a file changes after it was assessed, the assessment stays tied to the hash it saw and is reported as historical for that file.

## Use

```bash
pnpm install && pnpm build
node cli/chiron.js init ~/lab --name "Linear algebra" --objective "Solve eigenvalue problems unaided"
cd ~/lab && node cli/chiron.js resume          # finds .chiron/ by walking up
node cli/chiron.js tools                       # every command; the MCP server exposes the same set
```

Project selection: CLI `--project <path|alias>`, otherwise nearest `.chiron/project.yaml` upward. The MCP server never uses its own working directory: every call needs `project_root` or a registered alias (`chiron project-register`, reversible).

Skills: `chiron-setup`, `chiron-start`, `chiron-study`, `chiron-practice`, `chiron-assess`, `chiron-review`, `chiron-rediscover`. Claude Code also gets a read-only `assessor` agent.

## Safety

Chiron never executes learner code, never runs git, never syncs anywhere, refuses secret-like files, symlinks and paths outside the project (unless explicitly allowed), writes atomically under locks, rejects unsafe YAML (custom tags, duplicate keys) and unsupported schema versions, and checks each write by reading it back. Assessments are rule-checked: levels are capped by the assistance used, test-based claims need a check that really ran, and unverified items must be declared.

## Develop

`pnpm check` runs typecheck, tests (unit, e2e, real MCP client, packaging), release assembly and a smoke test.

## Limitations

- `${PLUGIN_ROOT}` expansion in `mcp.json` follows the Agent Plugins spec; Codex's handling of it is not documented and was not exercised here.
- YAML comments are preserved only in `competencies.yaml`; other records are machine-written.
- Locks are advisory files; they protect cooperating Chiron processes, not other editors.
- Chiron judges nothing by itself: assessments are written by the host model or a human, and Chiron only enforces that they are honest and consistent.
