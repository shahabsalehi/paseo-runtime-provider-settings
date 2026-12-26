Runtime Provider Settings edits configuration files for OpenCode (`opencode.jsonc`, `opencode.json`, and `cli.json`), OMP (`config.yml`), Claude Code (`settings.json`), Codex (`config.toml`), and Gemini CLI (`settings.json`).

All five runtimes are optional. Only runtimes available through Paseo or on the connected host’s `PATH` appear. Old configuration files alone do not add a runtime. OMP needs `omp` on `PATH`. If none are available, use **Check again** after a runtime becomes available.

Global defaults and workspace overrides use the same schema-driven interface across desktop, web, iOS, and Android:

1. In Paseo, open **Settings → Plugins → Runtime Provider Settings**, then select an installed runtime. Workspaces inherit its global settings.
2. On phones, open the workspace header’s **⋯ → Workspace runtime settings**, then choose a runtime. On wider layouts, use the active runtime’s **Settings** action under the prompt. If no workspace is known yet, choose an existing workspace before editing. Workspace edits can be reset to the inherited value.

Open a category such as **Agents**, **Providers**, or **MCP Servers**, or use **Search settings** to go directly to a field. The scope stays visible while you edit. Use **Settings options** to switch workspaces or files, inspect effective settings, open the raw editor, or refresh the schema.

Where the runtime defines a list of choices, pick from a Paseo menu. OpenCode also offers configured models, built-in and custom agents, common permission actions, and MCP connection types. Custom values remain available.

Open **Paseo tools, skills & MCP** in a runtime’s settings to see what the host supplies separately. Paseo injects its enabled built-in tools at launch; there’s nothing to copy to a workspace or runtime. If several Paseo provider IDs use the same runtime, choose an ID to see its tool policy. Opening from the composer shows the selected agent’s provider. Install Paseo skills once under **Settings → Host → Tools & prompts** for compatible runtimes on that host. Session- and plugin-supplied MCP servers are separate from native MCP settings. **MCP Server** in Paseo exposes Paseo tools to external clients; it is not a shared list of servers to import. **Effective settings** previews the native files only.

OpenCode edits validate against its bundled or refreshed JSON Schema before saving. Use **All field options (JSON)** to edit a single setting without replacing the whole file. In **Plugins**, add or remove directives in the current scope, or use **Order and options (JSON)** for package options and ordering. The effective view combines directives from the displayed files in global, workspace, then managed order; editing the workspace list does not copy global entries. Saving a directive changes configuration only; OpenCode loads the plugin.

OpenCode’s Add controls reject IDs already stored in the target file. Edit the existing entry to change it. Enter local MCP commands as a JSON list, for example `["node", "my tools/server.js", "--quiet"]`. Each item is one argument, even when it contains spaces. Managed system policy files are read-only.

OMP uses the installed `omp` command to discover its settings. Global edits use the active profile’s `config.yml`; workspace edits use `.omp/config.yml`. Both scopes recognize an existing `config.yaml`. An existing `.omp/settings.json` contributes inherited values but is not edited. Edit structured rules as JSON arrays of objects or use **Raw YAML**.

Claude Code uses its [published settings schema](https://json.schemastore.org/claude-code-settings.json). The workspace editor defaults to **Local (private)** (`.claude/settings.local.json`). **Project (shared)** edits `.claude/settings.json` without including private overrides. Open **Settings options** to inspect managed policy files, including individual read-only drop-ins.

Codex uses its [published configuration schema](https://developers.openai.com/codex/config-schema.json). Edit user `config.toml` or the workspace’s `.codex/config.toml`. Nested workspaces can inherit read-only settings from project directories within the registered root. Files outside that boundary are not previewed. Use **Raw TOML** for integers beyond the form’s exact range. Saving never changes project trust.

Gemini CLI uses its [published settings schema](https://raw.githubusercontent.com/google-gemini/gemini-cli/main/schemas/settings.schema.json). Edit user or workspace `.gemini/settings.json`. A workspace MCP server replaces the whole inherited server: set the command or URL first. For lists that combine across scopes, edit only the current file’s entries and use **Effective settings** to see the result. The composer button is available when Gemini is configured as an ACP provider in Paseo. Machine defaults and system overrides are read-only; saving does not change folder trust.

Requires Paseo 0.22.1 or newer. Git-based installation and updates require Git and npm on the daemon host. Paseo downloads the plugin’s locked production libraries from the configured npm registry with lifecycle scripts disabled. The plugin does not install coding agents.

The plugin reads and edits runtime configuration files on the daemon host and only allows workspace paths registered with Paseo (rejecting symlinks that escape the workspace). Before the first edit to an existing configuration file, a backup copy is saved under the host cache directory (`$XDG_CACHE_HOME/paseo-provider-settings/backups` or `~/.cache/paseo-provider-settings/backups`) rather than inside your project directory.

If the backup cannot be created or verified, saving stops. If the file changes while you edit raw text, the editor keeps your draft instead of overwriting the newer file. Copy the draft before choosing **Reload from Disk**, then reapply your changes.

To detect installed runtimes and keep schemas current, the daemon runs `<runtime> --version` on detected binaries (and `omp config list` in an isolated temporary directory for OMP) and performs outbound HTTPS `GET` requests to fetch published JSON Schemas from `opencode.ai`, `json.schemastore.org`, `developers.openai.com`, and `raw.githubusercontent.com`. Fetched schemas are cached locally under `$XDG_CACHE_HOME/paseo-provider-settings/schemas` (`~/.cache/paseo-provider-settings/schemas`); cached or bundled schemas are used offline. Schema requests do not include configuration values, workspace files, or credentials.

Form responses mask recognized credential fields; the raw editor shows the stored value. OpenCode’s `{env:VAR_NAME}` and `{file:...}` references remain visible in the form. Verified on desktop web and emulated mobile layouts; native iOS, Android, and Windows host environments have limited testing.
