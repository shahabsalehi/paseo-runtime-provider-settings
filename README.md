# Runtime Provider Settings for Paseo

Edit OpenCode, Oh My Pi, Claude Code, Codex and Gemini CLI settings in [Paseo](https://paseo.sh). See which file supplies a value, change it for one workspace and preview the result before starting a new session.

## Install

Use Paseo 0.22.1 or later with Git and npm on the daemon host. Enable plugins on the host. Open **Settings → Plugins → Plugin source**, paste the URL below and select **Install plugin**.

```text
https://github.com/shahabsalehi/paseo-runtime-provider-settings.git
```

Paseo installs the production dependencies from the lockfile with npm lifecycle scripts disabled. You only need the runtimes you use. If you install one later, select **Check again**.

## Use it

1. Set a default under **Settings → Plugins → Runtime Provider Settings**.
2. Open a workspace and enter `/runtime-settings`. On a phone, use **⋯ → Workspace runtime settings**.
3. Choose a setting, inspect its source and save an override. Check **Effective settings** to see how the files combine. **Reset to inherited** removes the override.

<p align="center">
  <img src="assets/mobile-categories.png" width="285" alt="OpenCode settings grouped by category in a sample workspace">
  <img src="assets/mobile-override.png" width="285" alt="A Claude Code workspace override with a reset to inherited option">
</p>

## Configuration files

| Runtime | Format | Global Config | Workspace Config | Schema Source |
| :--- | :--- | :--- | :--- | :--- |
| **OpenCode** | JSONC / JSON | `~/.config/opencode/opencode.jsonc` (`cli.json` for TUI) | `<workspace>/opencode.jsonc` (or `.opencode/opencode.jsonc`) | Bundled + `opencode.ai` |
| **OMP (Oh My Pi)** | YAML | `~/.omp/agent/config.yml` (or active profile) | `<workspace>/.omp/config.yml` | Installed `omp config list` |
| **Claude Code** | JSON | `~/.claude/settings.json` | `<workspace>/.claude/settings.local.json` & `.claude/settings.json` | Bundled + SchemaStore |
| **Codex** | TOML | `~/.codex/config.toml` (`$CODEX_HOME`) | `<workspace>/.codex/config.toml` | Bundled + `developers.openai.com` |
| **Gemini CLI** | JSONC / JSON | `~/.gemini/settings.json` | `<workspace>/.gemini/settings.json` | Bundled + `google-gemini/gemini-cli` |

See the [runtime guide](OVERVIEW.md) for merge rules, project scope and format-specific editing. OMP needs `omp` on the host’s `PATH`. The plugin also recognizes an existing `config.yaml`.

## Access and privacy

- The plugin runs on the connected daemon host. It checks installed runtimes using `--version` and reads the OMP schema using `omp config list` in a temporary directory.
- Settings are written to the selected configuration file. Workspace paths must be inside registered directories. System policies are read-only. Before the first edit to an existing file, the plugin saves a backup under `$XDG_CACHE_HOME/paseo-provider-settings/backups` or `~/.cache/paseo-provider-settings/backups`.
- **The raw editor can display secrets.** The form masks recognized credential fields. Review the selected file and scope before saving or sharing a screenshot.
- Schema refreshes contact `opencode.ai`, `json.schemastore.org`, `developers.openai.com` and `raw.githubusercontent.com` over HTTPS. The requests exclude credentials, configuration values and workspace files. Cached or bundled schemas are available offline.

## Development

Use Node.js 22.18 or later on the 22.x line, or Node.js 24 or later. Run the type check and tests from the repository root.

```bash
bash ci/check.sh
```

For a local installation, run `paseo plugin install "$PWD"` after installing the dependencies.

The optional `tests/*-live-check.sh` scripts start a local Paseo daemon and download runtime tools. Run them in a disposable Linux x64 environment. Set `PLAYWRIGHT_MODULE` (defaults to `playwright`), `CHROME_PATH` and `SCREENSHOT_DIR` as needed.

## License

[MIT](LICENSE). Bundled schemas retain their upstream licenses. See [third-party notices](THIRD_PARTY_NOTICES.md).
