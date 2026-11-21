<div align="center">

<img src="assets/chiron.svg" alt="Chiron" width="112" />

# Chiron

**Learning that you can prove.**

*Practice, evidence and honest assessment for Claude Code, Codex and the terminal.*

[How it works](#how-it-works) · [Getting started](#getting-started) · [What's inside](#whats-inside) · [Development](#development)

</div>

---

Chiron is for deliberate study of a subject over time: study goals and plans, sessions, practice, assessment and spaced review. It is not for one-off explanations, personal notes, reminders or ordinary coding; [docs/SCOPE.md](docs/SCOPE.md) is the contract. Chiron records what you actually did, with what help, and what the evidence supports. It works on any subject, in any directory you choose, and needs no other plugin. Nothing is judged by a score: it reports evidence and its limits.

## See the difference

| Without Chiron | With Chiron |
| --- | --- |
| Practice feels like progress because the task got done with help. | Every attempt records hints, pairing and scaffold, and caps the level they support. |
| One success is taken as "learned". | A level is corroborated only by two different tasks. |
| Mastery is a feeling. | Mastery needs independence, retention, corroboration and no open misconception. |
| Reviews happen when you remember. | Spaced review follows successive relearning, with the reason for each step. |

> The goal: you can do it alone, later, on a new problem.

## How it works

<div align="center">

`attempt` → `evidence` → `assessment` → `progress` → `next step`

</div>

1. **Attempt.** You try a task. Chiron records help used and your confidence before feedback.
2. **Evidence.** Your files stay where they are; Chiron stores a pointer and a SHA-256.
3. **Assessment.** The host model or a person writes a rubric assessment; Chiron checks it is honest and consistent.
4. **Progress.** Levels, retention, independence, calibration and mastery are derived from the records.
5. **Next step.** Each suggestion comes with its rationale and a review date.

## Try asking

> Set up a project to learn eigenvalue problems unaided.

> Give me a practice task on this, and no hints until I try.

> Assess my attempt against the success condition.

> What is due for review, and what should I rediscover?

> Set up a lab to practise list comprehensions in Python.

> Help me learn the proof that √2 is irrational.

> Check my handwritten solution (attached PDF).

## Getting started

### Claude Code

```bash
claude plugin marketplace add miguelcsx/chiron@marketplace
claude plugin install chiron@chiron
```

To set it up for everyone working in a project, commit this to the project's `.claude/settings.json`. The `marketplace` branch lists the plugin by a relative path, so once the folder is trusted this file alone installs it (run `/reload-plugins`, or set `CLAUDE_CODE_SYNC_PLUGIN_INSTALL=1` for `claude -p`):

```json
{
  "extraKnownMarketplaces": { "chiron": { "source": { "source": "github", "repo": "miguelcsx/chiron", "ref": "marketplace" } } },
  "enabledPlugins": { "chiron@chiron": true }
}
```

`"ref": "marketplace"` follows the latest release. To pin one, use its tag instead: every release from 0.3.1 on publishes `marketplace-v<version>` (for example `"ref": "marketplace-v0.3.2"`), which names that release's commit on the `marketplace` branch and is never moved; upgrading is changing that one string.

The plugin needs no runtime of its own: on first start `bin/chiron` downloads the standalone executable for the machine (macOS or glibc Linux, arm64 or x64) from the GitHub release of its version into the plugin data folder, checks it against the release's `SHA256SUMS`, and reuses it afterwards. While that first download runs, the MCP server answers `initialize` and `tools/list` from files shipped in the plugin, so the host lists Chiron's tools at once; the first tool call waits for the download. Without network, or on another platform, it runs the bundled JavaScript with Node.js 22 or newer instead.

### Codex

```bash
codex plugin marketplace add miguelcsx/chiron --ref marketplace
codex plugin add chiron@chiron
```

For a private repository, use the SSH form: `codex plugin marketplace add git@github.com:miguelcsx/chiron.git --ref marketplace`. The default branch also carries a Codex catalog (`.agents/plugins/marketplace.json`) whose `git-subdir` entry points at `plugins/chiron` on the `marketplace` branch, so adding the repository without `--ref` lists the same plugin (not exercised here).

### Claude Desktop / Claude web

Customize → Plugins → Add marketplace, then enter `miguelcsx/chiron`.

### Other MCP-compatible clients

Build with `pnpm install && pnpm build`, then run `bin/chiron mcp` (or `node server/main.js`) as a stdio MCP server; `bin/chiron` checks for Node 22 and prints one line on stderr when it cannot start. Every call needs `project_root` or a registered alias.

To reach the same tools from another device, `chiron mcp --http` serves MCP over Streamable HTTP on `127.0.0.1:8765`. It is stateless, answers `GET /healthz` without auth, and needs `Authorization: Bearer <token>` on every `POST /mcp`. The token lives in `$XDG_CONFIG_HOME/chiron/http-token` (Chiron's config directory), mode 0600; `chiron mcp token` prints it and `--rotate` replaces it, and the server refuses a token file that others can read. The `Bearer` scheme is matched in any case. A request with an `Origin` header not listed in `--allow-origin` gets 403, and so does one whose `Host` is not a loopback name (`localhost`, `127.0.0.1`, `::1`), which stops DNS rebinding; with `--public` the reverse proxy checks the host instead. Any host other than loopback needs `--public`: put a TLS reverse proxy in front and pass `--public --allow-origin`. Over HTTP only the review profile is served (`chiron_review_record`, `chiron_item_check`, `chiron_attempt_record`, `chiron_hint_record`, `chiron_self_report`, `chiron_plan`, `chiron_progress`, `chiron_resume`, `chiron_session_start`, `chiron_session_end`); `--tools all` serves everything else, and is best kept on loopback. A remote caller never creates a project (`chiron_project_init` is not served) and names only projects this machine already serves: the registered ones (`chiron project-register <dir>`) and those given with `--project <dir>` (repeatable) at start. Any other `project_root` gets the same `NOT_SERVED` error whether the path exists or not. Over HTTP, artifacts must live inside the project: `allow_external` is refused, so a file outside it is never read or preserved. The server never runs git, and its writes take the same locks as stdio.

## What's inside

| Component | What it is |
| --- | --- |
| MCP server (`server/`) | The tools that read and write `.chiron/`. |
| CLI (`cli/chiron.js`) | The same tools for agents without MCP. |
| Skills | `chiron-start` (resume and route), `chiron-plan` (setup, goals, weekly plan), `chiron-learn` (new concepts), `chiron-practice` (exercises, code labs, proofs), `chiron-review` (quizzes and due reviews), `chiron-assess` (checking work, including PDFs and photos). Each embeds the same tutor contract (`skills/_shared/tutor-contract.md`) and a CLI fallback. |
| Agents | A read-only `assessor` (fresh-pass assessment) and an optional `item-author` (writes and verifies practice items). Hosts without subagents follow the same steps inline. |
| Hook | `SessionStart` prints at most one factual line (reviews due, nearest goal, days since last study, an interrupted session) when a default project resolves, and nothing otherwise. |
| Docs | [`docs/LEARNING_SCIENCE.md`](docs/LEARNING_SCIENCE.md), the evidence behind each rule. |

## How it stores data

Everything lives as readable YAML in `.chiron/` inside a project directory **you** pick (`chiron init`). Your own files stay where they are: Chiron stores a pointer and a SHA-256, and keeps a read-only copy only when you opt in (`preserve`).

```
.chiron/
  project.yaml  competencies.yaml  audit.jsonl
  activities/ attempts/ assessments/ reviews/ rediscoveries/
  goals/ sessions/ items/ hints/
  exports/ snapshots/ cache/        # cache/ is gitignored and rebuildable
```

`cache/index.json` keeps the parsed form of each record, keyed by file size and modification time, so only changed files are parsed again. It is never the source of truth: delete it at any time and the next read rebuilds it from the YAML. With 10,000 records, a cold `today` plan takes about 1.2 s and later calls about 0.2 s on a laptop. Tool outputs stay under 8,000 characters at that scale: long lists are cut to their first rows and report a `*_total` count, and `limit` widens them.

Records are append-only: attempts and assessments are never overwritten. Corrections are new records (`chiron_attempt_supersede`, `chiron_activity_close`, a revised goal or item), so history stays readable. If a file changes after it was assessed, the assessment stays tied to the hash it saw and is reported as historical for that file.

## Use it from a terminal or an agent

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

`chiron doctor` checks the install (Node version, plugin bundle, registry, project permissions, `.gitattributes`, merge conflict markers left in records, snapshot size, the HTTP token file's mode and every running HTTP listener, one record per listener) and exits 1 on a failure. `chiron hook session-start` is what the session hook runs. Both bundles refuse to start on Node older than 22.

If the MCP server cannot load its tools, it still answers the host, names the cause in its instructions, and appends it to `server.log` in the plugin data directory (or Chiron's config directory). `chiron doctor` shows the last line of that log. `chiron mcp` serves the same tools over stdio, for hosts that take a command instead of a plugin.

`chiron setup agents-md` adds a short Chiron block (between `<!-- chiron:begin -->` and `<!-- chiron:end -->`) to `AGENTS.md` in the current directory, or to `--file`, so agents that read that file know the CLI exists. Running it again updates the block in place. `--check` writes nothing and exits 1 when a change is due. `--remove` takes the block out byte for byte, and deletes the file if setup created it.

To test scheduling from outside (later days, a two-week gap), set `CHIRON_NOW=2026-03-01T09:00:00Z`: the clock starts there and runs at real speed. Records written under it carry the simulated time, so use it only on throwaway projects; `project-status` and `doctor` report it while it is set.

## How it decides what you have learned

Chiron's rules follow the learning-science evidence summarised in [`docs/LEARNING_SCIENCE.md`](docs/LEARNING_SCIENCE.md):

- **Performance is not learning.** A level is capped by the help received (hints, pairing, generated code) and by the task's scaffold (worked example, completion, full problem). Superseded assessments stop counting.
- **One task is provisional.** A level is *corroborated* only when two different tasks support it.
- **Retention** needs an unassisted success at least a day after the first one. **Independence** needs an unassisted, successful transfer task.
- **Mastery** is claimed only with independence, retention, corroboration and no open misconception. Misconceptions close only when an assessment records them as resolved.
- **Help is recorded by the server.** Hints go through `chiron_hint_record` on a ladder (L0 nudge to L4 bottom-out), and an attempt's assistance label is derived from them; a declared label can only raise it. A revealed answer makes a review "forgot".
- **Calibration**: the learner's confidence, given before feedback, is compared with results (Brier score, calibration curve). A confident error must name the misconception, and a follow-up on it is scheduled.
- **Spaced review** uses FSRS-6 memory states with successive relearning: a new or lapsed unit needs three correct retrievals spaced within a session before it is scheduled across days. Only first tries update the schedule.
- **Mastery** also requires success on an unseen variant of a vetted item; agent-written items start unvetted.
- **The planner** (`chiron_plan`, horizon `next`, `today` or `week`) orders due reviews, drills, open work and new material within a time budget, interleaves look-alike competencies once each is known, defers new material when the success rate is low or the backlog is high, and gives the rule and reason behind every entry.
- **Code labs** (`chiron_lab_create`) put the learner files in their own folder, keep hidden tests and the reference under `.chiron/labs`, detect the toolchain and return the test command. A Rust lab gets the `Cargo.toml` that `cargo new --lib` would make, a Python lab gets `pythonpath = ["."]` for pytest, and `runner_prefix` (per call or in the project settings) puts a wrapper such as `nix shell nixpkgs#cargo -c` in front of every command. Without the toolchain the lab is still written and its tests are marked `not_run`. Chiron never runs the commands; the learner does, and the real result is recorded as a check.
- **Proofs** (`chiron_proof_ladder`) become a chain of sessions: explain a worked proof line by line, rebuild it from a faded skeleton, produce it whole, then find the flaw in a broken variant.
- **PDF and handwritten work** (`chiron_evidence_add`) is pinned by hash with a transcription, its fidelity and the regions that could not be read; unreadable work is inconclusive, never a wrong answer.
- **Honest progress.** `chiron_progress` with `view: "timeline"` shows week-by-week windows with deltas against the previous week, and `chiron_resume` reports time since the last study, due reviews and interrupted sessions. No scores; study days in a row are reported as a plain count (`consecutive_days`).
- Every suggested next step comes with its rationale: diagnose, fix misconceptions, prerequisites, worked example, fade the scaffold, drop hints, delayed retrieval, transfer, corroborate.

Main tools: `chiron_goal_set`, `chiron_session_start` / `chiron_session_end`, `chiron_plan`, `chiron_hint_record`, `chiron_attempt_record` / `chiron_attempt_supersede`, `chiron_self_report` (what the learner says they studied, kept as low-confidence evidence), `chiron_assessment_record`, `chiron_review_record`, `chiron_item_upsert` / `chiron_item_check` / `chiron_practice_set`, `chiron_lab_create` / `chiron_lab_get`, `chiron_proof_ladder`, `chiron_evidence_add`, `chiron_competency_upsert` (one or a batch, with `dry_run`), `chiron_activity_close`, `chiron_progress` (views `competencies`, `calibration`, `scheduler`, `timeline`, `outcomes`), `chiron_resume` (answers `no_study` when there is none yet), `chiron_overview` (due reviews and next step across registered projects, read-only), `chiron_exam_build` (an unaided mixed exam set from vetted items, writes nothing), `chiron_project_settings` and `chiron_export` (markdown or ndjson). The deprecated `chiron_review_queue` and `chiron_export_summary` were removed in 0.4.0: use `chiron_plan` and `chiron_export`. CLI shortcuts: `next`, `today`, `week`, `start`, `stop`, `quiz`, `timeline`, `events`. Existing `.chiron/` projects are read as they are; older records are migrated on read.

## Safety

Chiron never executes learner code, never runs git, never syncs anywhere, refuses secret-like files, symlinks and paths outside the project (unless explicitly allowed), writes atomically under locks, rejects unsafe YAML (custom tags, duplicate keys) and unsupported schema versions, and checks each write by reading it back. Assessments are rule-checked: levels are capped by the assistance used, test-based claims need a check that really ran, and unverified items must be declared.

Answer keys, hidden tests and lab references are stored in `.chiron/` on the learner's own disk. Tool outputs never show them to the learner, but anyone who opens those files can read them: local-first means the learner is trusted with their own data, and Chiron does not guard against them looking.

## Development

```bash
pnpm install
pnpm check      # size limit, typecheck, tests, release assembly, smoke
pnpm release    # assembles build/marketplace
```

Source landmarks: `src/domain/` (rules), `src/storage/` (YAML store), `src/tools/registry.ts` (tool list shared by MCP and CLI), `src/cli.ts`, `scripts/release.mjs`. See [CONTRIBUTING.md](CONTRIBUTING.md). Tagging `v<version>` publishes the `marketplace` branch and tags its commit `marketplace-v<version>`.

## Limitations

- Every host starts Chiron through the plugin's own `bin/chiron`, never a `node` or `chiron` found on PATH: `.mcp.json` and the hook use `${CLAUDE_PLUGIN_ROOT}/bin/chiron`, and `mcp.json` uses `./bin/chiron`, which the Agent Plugins spec resolves against the plugin root. Codex's handling of that relative command was not exercised here. Codex runs `hooks/hooks.json` once its hash is trusted and sets `CLAUDE_PLUGIN_ROOT` for compatibility; that path was not exercised here either. The server answers `initialize` and `tools/list` from files written at build time, well inside Codex's default 10 s `startup_timeout_sec`, so the plugin sets none.
- When the session hook cannot start (no executable downloaded yet and no Node 22, or a missing build), it shows the reason as a warning instead of staying silent. The hook never downloads; the MCP server's first start does.
- The executable download is an HTTPS request to the GitHub release; for a private repository, where that request gets 404, the launcher asks the GitHub CLI (`gh release download`, which needs `gh auth login`). When neither works, Node runs. `CHIRON_RELEASE_URL` points it at a mirror, and `CHIRON_RUNTIME=node` (or `binary`) forces one runtime.
- `chiron doctor` does not start the MCP server: it reads the start-up log, and the stdio handshake itself is covered by `pnpm smoke`.
- Routing is measured with `evals/routing/` (`claude plugin eval`, should-trigger and should-not-trigger cases; see `docs/SCOPE.md`), which needs a live model and is run by hand before a release.
- YAML comments are preserved only in `competencies.yaml`; other records are machine-written.
- Locks are advisory files; they protect cooperating Chiron processes, not other editors.
- Chiron judges nothing by itself: assessments are written by the host model or a human, and Chiron only enforces that they are honest and consistent.

---

<div align="center">

<img src="assets/chiron.svg" alt="" width="32" />

**Chiron**: learning with evidence.

*Performance is not learning.*

</div>
