# Runtime Provider Settings (Paseo Plugin)

Git URL for Paseo

~~~text
https://github.com/shahabsalehi/paseo-runtime-provider-settings.git
~~~

<p align="center">
  <img src="assets/mobile-categories.png" width="285" alt="OpenCode settings by category">
  <img src="assets/mobile-override.png" width="285" alt="Claude Code workspace override">
</p>

A [Paseo](https://paseo.sh) plugin for editing coding-agent settings. Inspect where a value comes from, change a global default or workspace override, and preview the combined settings before opening a new session.

## Supported Runtimes

All runtimes are optional. The plugin checks the connected daemon’s `PATH`, available Paseo providers, and executable commands configured for providers in the active daemon config—not the device running the UI. A leftover configuration file does not count as an installation. OMP needs an executable available through its configured Paseo command or the daemon’s `PATH` to read its settings schema. With no supported runtimes, **Check again** repeats discovery without installing anything.

| Runtime | Format | Global Config | Workspace Config | Schema Source |
| :--- | :--- | :--- | :--- | :--- |
| **OpenCode** | JSONC / JSON | `~/.config/opencode/opencode.jsonc` (`cli.json` for TUI) | `<workspace>/opencode.jsonc` (or `.opencode/opencode.jsonc`) | Bundled + `opencode.ai` |
| **OMP (Oh My Pi)** | YAML | `~/.omp/agent/config.yml` (or active profile) | `<workspace>/.omp/config.yml` | Installed `omp config list` |
| **Claude Code** | JSON | `~/.claude/settings.json` | `<workspace>/.claude/settings.local.json` & `.claude/settings.json` | Bundled + SchemaStore |
| **Codex** | TOML | `~/.codex/config.toml` (`$CODEX_HOME`) | `<workspace>/.codex/config.toml` | Bundled + `developers.openai.com` |
| **Gemini CLI** | JSONC / JSON | `~/.gemini/settings.json` | `<workspace>/.gemini/settings.json` | Bundled + `google-gemini/gemini-cli` |
| **Pi** | JSON | `~/.pi/agent/settings.json` (or `$PI_CODING_AGENT_DIR`) | `<workspace>/.pi/settings.json` | Bundled + `pi.dev` |
| **Antigravity CLI** | JSON | `~/.gemini/antigravity-cli/settings.json`; MCP: `~/.gemini/config/mcp_config.json` | MCP: `<workspace>/.agents/mcp_config.json` | Bundled + `antigravity.google` |

## Features

- **Global & Workspace scopes:** Open **Runtime settings** directly from the Paseo sidebar to edit machine-wide defaults. Open workspace overrides from the composer bar (wide modal or compact full-screen route), workspace header **⋯ → Workspace runtime settings**, Command Center, or `/runtime-settings`. The plugin also remains available under **Settings → Plugins**.
- **Inheritance & one-click reset:** Workspaces inherit Global defaults automatically. Only deliberate overrides are written to workspace files, and any overridden key can be reset back to its inherited value.
- **Instructions:** See which files supply guidance, why one takes priority, and which may load on demand. Open one file, review the change, then save. Use **Settings options → Choose a workspace** to compare project files with global defaults. Parent and managed files stay read-only.
- **OpenCode file order:** In a workspace, open **Settings options** to see inherited and local files in order. **Save changes to** selects one file when several are available. Direct files load before `.opencode` files, even in a nested project. Parent folders are read-only from the child workspace.
- **Codex profiles (0.134+):** Select or create a profile in Global Defaults to edit `<name>.config.toml`. In a workspace, **Profile preview** shows the inheritance without switching sessions. Workspace edits still go to the project file.
- **File editing:** Structured edits preserve surrounding comments where supported by the format. OMP rules use JSON arrays of objects; OpenCode local MCP commands use JSON arrays of strings. In a merged list, edit only the entries for this file. **Effective settings** shows all layers.
- **Scope safety:** Claude Code’s shared project form excludes private overrides. Pi and Antigravity project files remain subject to each runtime’s trust rules; a Pi project MCP entry can change only its enabled state. Gemini CLI replaces entire MCP servers, so a new override must specify its own transport. Codex previews inherited project files within registered roots. OMP also recognizes an existing `config.yaml`.
- **Pre-write schema validation:** Validates every structured edit and raw save against JSON Schema (Draft-07 and Draft 2020-12) before atomically writing to disk.
- **Paseo boundary transparency:** Dedicated **Paseo tools, skills & MCP** screen clearly separates host-injected Paseo tools, skills, and session MCP servers from native runtime config files.
- **Safety boundaries:** Workspace files must resolve inside registered directories. Form responses mask recognized credential fields. The raw editor shows the actual file, including secrets. If the file changed on disk, copy your draft before selecting **Reload from Disk**. Editing an existing file stops if its first-write backup cannot be created or verified under `$XDG_CACHE_HOME/paseo-provider-settings/backups` (default `~/.cache/paseo-provider-settings/backups`).

## Requirements

- Paseo `>=0.22.1`
- For Git installation: Git and npm on the daemon host. No npm account or runtime bundle is required.
- For development and tests: Node.js 22.18+ on the 22.x line, or Node.js 24+ (native TypeScript support and module hooks).

## Installation

For a Git installation, paste the trusted repository’s HTTPS clone URL into **Settings → Plugins → Plugin source** and select **Install plugin**. Enable plugins on the host. On install and update, Paseo runs `npm ci` against the committed lockfile to install only the plugin’s production libraries, with lifecycle scripts disabled. It does not install coding agents. Paseo compiles the TypeScript entries.

For a local directory installation, run from the root of a trusted checkout on the daemon host:

```bash
npm ci --omit=dev --ignore-scripts --no-audit --no-fund
paseo plugin install "$PWD"
```

## Network & Host Access Disclosure

- **Local files:** Reads and writes only the supported runtime configuration files on the daemon host (global paths and Paseo-registered workspace paths). Read-only system/managed policy files are never modified.
- **Local CLI probes:** Runs `<runtime> --version` only for known binaries found on `PATH`. Configured provider commands are checked for an executable file but never launched for detection. OMP uses `omp config list` in an isolated temporary directory to discover settings.
- **Outbound requests:** Fetches upstream JSON Schemas from `opencode.ai`, `json.schemastore.org`, `developers.openai.com`, `raw.githubusercontent.com`, `pi.dev`, and `antigravity.google` over HTTPS. Schemas are cached under `$XDG_CACHE_HOME/paseo-provider-settings/schemas`. If the network or schema is unavailable, the plugin uses a cached or bundled schema. Schema requests do not include configuration values, workspace files, or credentials.

## Development & Testing

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm test
```

The optional `tests/*-live-check.sh` scripts run a local Paseo daemon and download test tools into temporary directories (Linux x64). Run them in a disposable environment. Each runtime-specific script tests one CLI, not a prerequisite for using the plugin. Set `PLAYWRIGHT_MODULE` (defaults to `playwright`), `CHROME_PATH` (optional), and `SCREENSHOT_DIR` (optional) as needed.

## License

[MIT](LICENSE). Bundled upstream JSON Schemas retain their respective licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
