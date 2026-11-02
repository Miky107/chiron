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
node cli/chiron.js schema attempt-record       # JSON Schema of a command's input
node cli/chiron.js progress --json '{"competency":"eigen"}'
```

The CLI is built for AI agents, not people at a terminal. It never prompts. It reads stdin only with `--input -`, so an open pipe cannot block it. Unknown flags and stray arguments are errors. Every result, usage errors included, is one compact JSON line, `{"ok":true,"data":…}` or `{"ok":false,"error":{"code","message","hint"}}`, with exit code 1 on error; `--pretty` indents it. When input is invalid, the hint names the `schema` command to consult.

Project selection: CLI `--project <path|alias>`, otherwise nearest `.chiron/project.yaml` upward. The MCP server never uses its own working directory: every call needs `project_root` or a registered alias (`chiron project-register`, reversible).

Skills: `chiron-tutor` (shared tutoring principles), `chiron-setup`, `chiron-start`, `chiron-study`, `chiron-practice`, `chiron-assess`, `chiron-review`, `chiron-rediscover`. Claude Code also gets a read-only `assessor` agent.

## How it decides what you have learned

Chiron's rules follow the learning-science evidence summarised in [`docs/LEARNING_SCIENCE.md`](docs/LEARNING_SCIENCE.md):

- **Performance is not learning.** A level is capped by the help received (hints, pairing, generated code) and by the task's scaffold (worked example, completion, full problem). Superseded assessments stop counting.
- **One task is provisional.** A level is *corroborated* only when two different tasks support it.
- **Retention** needs an unassisted success at least a day after the first one. **Independence** needs an unassisted, successful transfer task.
- **Mastery** is claimed only with independence, retention, corroboration and no open misconception. Misconceptions close only when an assessment records them as resolved.
- **Calibration**: the learner's confidence, given before feedback, is compared with results, so confident errors can be targeted.
- **Spaced review** follows successive relearning: unassisted recall lengthens the interval, partial recall steps it back, and forgetting restarts it.
- Every suggested next step comes with its rationale: diagnose, fix misconceptions, prerequisites, worked example, fade the scaffold, drop hints, delayed retrieval, transfer, corroborate.

## Safety

Chiron never executes learner code, never runs git, never syncs anywhere, refuses secret-like files, symlinks and paths outside the project (unless explicitly allowed), writes atomically under locks, rejects unsafe YAML (custom tags, duplicate keys) and unsupported schema versions, and checks each write by reading it back. Assessments are rule-checked: levels are capped by the assistance used, test-based claims need a check that really ran, and unverified items must be declared.

## Develop

`pnpm check` runs typecheck, tests (unit, e2e, real MCP client, packaging), release assembly and a smoke test.

## Limitations

- `${PLUGIN_ROOT}` expansion in `mcp.json` follows the Agent Plugins spec; Codex's handling of it is not documented and was not exercised here.
- YAML comments are preserved only in `competencies.yaml`; other records are machine-written.
- Locks are advisory files; they protect cooperating Chiron processes, not other editors.
- Chiron judges nothing by itself: assessments are written by the host model or a human, and Chiron only enforces that they are honest and consistent.
