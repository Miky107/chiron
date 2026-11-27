# Contributing

## Setup

```bash
pnpm install
pnpm check
```

Node 22 or newer and pnpm are required.

## Rules that CI enforces

`pnpm check` runs everything below; a change is ready when it passes.

- **Files stay at or under 500 lines** (`pnpm check:loc`, over `src`, `test` and `scripts`).
- **Types and tests**: strict TypeScript, vitest unit, end-to-end, real MCP client and packaging tests.
- **Release assembly and smoke test**: `build/marketplace` is built and the packaged CLI is run from it.
- **Runs alone**: shipped content must not name any other plugin, project or personal path.
- **Versions agree** across `package.json`, `plugin.json` and `.claude-plugin/plugin.json`, and any catalog entry that declares a version.
- **Changed plugin, higher version** (`pnpm check:version`): when anything the release copies into the plugin (`BUNDLE_INPUTS` in `scripts/check-version.mjs`) differs from the previous `v*` tag, the version must be above that tag's. It needs full history and tags, so CI checks out with `fetch-depth: 0` and a shallow clone fails.

## Design rules

- Chiron is not tied to any topic. Nothing in `src`, skills or agents may assume a subject.
- Chiron records evidence; it never judges by itself and never executes learner code.
- The CLI is driven by AI agents: no prompts, one JSON object per result, errors carry a hint.
- Keep algorithms at the lowest practical complexity.
- Every learning rule cites its basis in `docs/LEARNING_SCIENCE.md`.

## Commits

`type(scope): summary`, at most 1000 changed lines each, with no attribution trailers.

## Releasing

Every release that changes the plugin raises its semantic version (`MAJOR.MINOR.PATCH`): Claude Code pins an installed plugin to the `version` in its `plugin.json` and updates it only when that version changes. Set it everywhere at once with `pnpm version:set <version>` (it also accepts the tag form `v<version>`), commit, then push the tag `v<version>`. Both publish paths refuse a build that differs from the published one under the same or a lower version (`scripts/release-version.mjs`). The `marketplace` workflow checks that the tag equals the version, runs `pnpm check`, and publishes `build/marketplace` on the `marketplace` branch (the same `pnpm release:marketplace` step, reusing that build), which is what the root `.claude-plugin/marketplace.json` installs from. When that branch already holds the same tree (for example a release published by hand before the tag), the workflow commits nothing. Either way it attaches `release.json` (name, version, `git_sha`, `marketplace_sha`, `marketplace_tree`, and the sha256 of each asset) and the plugin archive `<name>-<version>.tar.gz` to the GitHub release of the tag (`scripts/release-manifest.mjs`). Last, it tags that marketplace commit `marketplace-v<version>` (`scripts/marketplace-tag.mjs`), the immutable pin for consumers: the tag is created once, kept when a rerun finds it naming the same commit, and a rerun that finds it naming another commit fails instead of moving it.

Before the branch moves, the workflow also builds the standalone executables with `bun build --compile` (`pnpm compile`, on macOS, cross-compiling Linux: `chiron-{darwin,linux}-{arm64,x64}`, their `.gz` and `SHA256SUMS`), starts the darwin-arm64 and linux-x64 ones through the assembled plugin's launcher without Node (`pnpm smoke:binary`), and passes them to the publish job on a draft release (no Actions artifacts), which it publishes before the branch moves, so a published version always has its executables. They are never committed to the `marketplace` branch. Locally, `nix shell nixpkgs#bun -c pnpm compile --host` then `pnpm smoke:binary` (after `pnpm release`) does the same for this machine. A release published by hand with `pnpm release:marketplace` has no executables until the tag's workflow runs; until then the launcher runs Node.

To publish from a clean checkout without a tag, run `pnpm release:marketplace` (`--dry-run` to only build and compare). It rebuilds and smoke-tests `build/marketplace`, then adds one commit whose tree depends only on the source commit and whose parent is the remote branch's current head, and pushes it as a fast-forward: the branch keeps every release in a linear history and is never force-pushed, so a concurrent publish makes the push fail rather than overwrite it. When the remote branch already holds that tree it publishes nothing. The commit is signed when `commit.gpgSign` is on, like the source commits. To publish a release by hand and keep its signed commit, run `pnpm release:marketplace` first and push the signed tag `v<version>` afterwards: the workflow then finds the tree already published and only attaches the release files. The plugin starts its server through `bin/chiron mcp`, whose bytes stay the same across releases. In this checkout, `.mcp.json` runs `./bin/chiron mcp` against the last `pnpm build`.

## Layout

- `src/`: domain rules, storage, tools registry, MCP server, CLI.
- `skills/`, `agents/`, `hooks/`: plugin content. The tutor contract and CLI fallback live once in `skills/_shared/`; edit them there and run `pnpm skills` to copy them into every `SKILL.md` (the release refuses stale copies). `docs/SCOPE.md`: the scope contract every skill description, the MCP instructions and the hook mirror. `evals/routing/`: should-trigger and should-not-trigger cases for `claude plugin eval`, run by hand with a live model. `assets/`: icon.
- `marketplace/`: catalog templates copied into the build.
- `scripts/`: build, release assembly, smoke, release and size checks.
- `docs/`: the evidence behind the rules.
