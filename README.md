# Chiron plugin marketplace

Generated from https://github.com/miguelcsx/chiron by CI. Do not edit by hand.

- Claude Code: `claude plugin marketplace add miguelcsx/chiron@marketplace`, then `claude plugin install chiron@chiron`.
  Or declare it in a project's `.claude/settings.json`; once the folder is trusted that file is enough (run
  `/reload-plugins`, or set `CLAUDE_CODE_SYNC_PLUGIN_INSTALL=1` for a `claude -p` run):

```json
{
  "extraKnownMarketplaces": {
    "chiron": {
      "source": {
        "source": "github",
        "repo": "miguelcsx/chiron",
        "ref": "marketplace"
      }
    }
  },
  "enabledPlugins": {
    "chiron@chiron": true
  }
}
```

- Codex: `codex plugin marketplace add miguelcsx/chiron --ref marketplace`, then `codex plugin add chiron@chiron`.
