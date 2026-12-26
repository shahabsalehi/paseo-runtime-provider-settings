Runtime Provider Settings edits configuration files for OpenCode (`opencode.jsonc`, `opencode.json`, and `cli.json`), OMP (`config.yml`), Claude Code (`settings.json`), Codex (`config.toml`), and Gemini CLI (`settings.json`).

All five runtimes are optional. Only runtimes available through Paseo or on the connected host’s `PATH` appear. Old configuration files alone do not add a runtime. OMP needs `omp` on `PATH`. If none are available, use **Check again** after a runtime becomes available.

Global defaults and workspace overrides use the same schema-driven interface across desktop, web, iOS, and Android:

1. In Paseo, open **Settings → Plugins → Runtime Provider Settings**, then select an installed runtime. Workspaces inherit its global settings.
2. On phones, open the workspace header’s **⋯ → Workspace runtime settings**, then choose a runtime. On wider layouts, use the active runtime’s **Settings** action under the prompt. If no workspace is known yet, choose an existing workspace before editing. Workspace edits can be reset to the inherited value.

Open a category such as **Agents**, **Providers**, or **MCP Servers**, or use **Search settings** to go directly to a field. The scope stays visible while you edit. Use **Settings options** to switch workspaces or files, inspect effective settings, open the raw editor, or refresh the schema.

**Customizations → Instructions** shows the file order within the registered project. Claude Code uses `CLAUDE.md` and personal `CLAUDE.local.md`; OpenCode can fall back to `CLAUDE.md` in folders without `AGENTS.md`. OMP checks the active profile and nearest non-empty `.omp` folder. Codex prefers `AGENTS.override.md` and limits project text by byte count. For Gemini, check a subfolder to see on-demand context. This is a disk preview, not a transcript of an agent’s session. Remote references, patterns and imports aren’t expanded. Linked files, non-text files and documents over 512 KiB aren’t editable. Keep private information out of guidance.

Choose an existing file or create one on first save. **Review changes** shows what will change before you save that file. If another editor changed it, copy your draft before discarding it to reload.

**Skills** explains where a skill comes from, when two files share a name and which file takes priority. Edit the name, description and instructions without changing scripts or reference files. Codex uses the shared `.agents/skills` folder; Gemini prefers that alias to its own folder at the same scope. Installed packages and other runtimes’ compatibility locations are for reference only. Discovery does not install or activate anything.

**Custom agents** edits individual specialist prompts, delegation descriptions, model choices and supported tool limits. OpenCode identifies a nested agent by its path unless the file specifies a name. Matching inline settings merge with it. Codex agent files can restrict features but do not grant sandbox or provider privileges. Package and remote agents are for inspection only.

**Slash commands** saves prompt templates, not their output. For example, `team/review` appears as `/team/review` in OpenCode and `/team:review` in Gemini CLI or Claude Code. OMP uses a single name. Arguments, file references and shell fragments are left untouched; review them before invoking the command in the runtime. In Codex, use **Skills** instead.

Search for a customization by name or use **More customizations**. In **Guidance rules**, check an example such as `src/app.ts` without opening it. Claude Code uses file access to load path-specific rules. OMP distinguishes sticky guidance, rulebook suggestions and triggers that require session context. These rules instruct the agent; they do not authorize a tool.

**MCP server files** edits one server in a Claude project’s `.mcp.json`, an OMP profile’s `mcp.json` or a workspace’s `.omp/mcp.json`. Enter local arguments one per line. Use references such as `Authorization=Bearer ${TOKEN}` instead of secrets. Imported configurations are read-only. Saving does not start, connect to or approve a server.

In OMP **Models and providers**, enter `lab` to define a provider or `lab/assistant` for a model. Choose its protocol and use an environment variable name for a key. Model roles are separate: defining a model doesn’t select it or contact the server. Profiles use `models.yml`, or `models.yaml` if the first file is absent.

OMP **Language servers** shows which file supplies each field. Project-root files override `.omp`, the profile and home defaults. A new settings object replaces the previous object in full. Edit just the selected JSON or YAML entry; this page never looks for a binary or starts a server.

**Tool approval rules** lets you review and edit your own Codex prefix rules and Gemini CLI tool policies. Compare a simple Codex command without running it. The strictest matching prefix wins; project rules require trust. Gemini uses priority within each tier, and its workspace policies have no effect in 0.74.1. Administrator rules, project files and advanced expressions stay read-only. Check every **allow** decision before saving.

**Hooks and workflows** separates automatic event handlers from Claude’s manually invoked workflows. Check repeated registrations, the file that declares each one and any local script it refers to. Review changes to your own command or prompt before saving. Scripts, installed packages and organization rules are read-only. This view never runs code or grants trust.

**Plugin inventory** lists local manifests, marketplaces, discovered modules and configured packages. Open an entry to see its source and any declared contributions. A file on disk doesn’t prove the runtime loaded it. Inventory never installs, updates or imports packages.

**System prompts and styles** separates Claude output styles, OMP replacements, additions and model-specific instructions, Codex’s referenced model prompt and Gemini’s optional system prompt from ordinary project instructions. Editing a file doesn’t select a style, change a model, evaluate a template or set an environment variable. Check which source takes priority before saving a replacement.

**Terminal themes** previews direct colors from custom Claude, OpenCode, OMP, Gemini and Codex theme files. Find a token and enter a hex color. The editor keeps references and other settings intact. A terminal already using the theme may reload it, but saving never switches themes or recolors Paseo.

**Terminal shortcuts** groups Claude Code and OMP remaps by where they apply. Choose an action and type its shortcut. Disable unbinds it; reset removes only that override. A named OMP profile inherits shortcuts from the default profile. These files never register shortcuts in Paseo. OpenCode keybinds remain in its CLI settings.

Where the runtime defines a list of choices, pick from a Paseo menu. OpenCode also offers configured models, built-in and custom agents, common permission actions, and MCP connection types. Custom values remain available.

Open **Paseo tools, skills & MCP** in a runtime’s settings to see what the host supplies separately. Paseo injects its enabled built-in tools at launch; there’s nothing to copy to a workspace or runtime. If several Paseo provider IDs use the same runtime, choose an ID to see its tool policy. Opening from the composer shows the selected agent’s provider. Install Paseo skills once under **Settings → Host → Tools & prompts** for compatible runtimes on that host. Session- and plugin-supplied MCP servers are separate from native MCP settings. **MCP Server** in Paseo exposes Paseo tools to external clients; it is not a shared list of servers to import. **Effective settings** previews the native files only.

OpenCode edits validate against its bundled or refreshed JSON Schema before saving. Use **All field options (JSON)** to edit a single setting without replacing the whole file. In **Plugins**, add or remove directives in the current scope, or use **Order and options (JSON)** for package options and ordering. The effective view combines directives from the displayed files in global, workspace, then managed order; editing the workspace list does not copy global entries. Saving a directive changes configuration only; OpenCode loads the plugin.

In **Settings options → File order**, OpenCode’s direct project files appear first, from the registered root down to this workspace, then `.opencode` files in the same order. JSON loads before JSONC in the same folder. **Save changes to** chooses a local file when there are several. A later file can still win: check **Effective source** on the setting. Open the parent workspace to edit its file. The preview excludes files above the registered root and does not follow redirected project config files.

OpenCode’s Add controls reject IDs already stored in the target file. Edit the existing entry to change it. Enter local MCP commands as a JSON list, for example `["node", "my tools/server.js", "--quiet"]`. Each item is one argument, even when it contains spaces. Managed system policy files are read-only.

OMP uses the installed `omp` command to discover its settings. Global edits use the active profile’s `config.yml`; workspace edits use `.omp/config.yml`. Both scopes recognize an existing `config.yaml`. An existing `.omp/settings.json` contributes inherited values but is not edited. Edit structured rules as JSON arrays of objects or use **Raw YAML**.

Claude Code uses its [published settings schema](https://json.schemastore.org/claude-code-settings.json). The workspace editor defaults to **Local (private)** (`.claude/settings.local.json`). **Project (shared)** edits `.claude/settings.json` without including private overrides. Open **Settings options** to inspect managed policy files, including individual read-only drop-ins.

Codex uses its [published configuration schema](https://developers.openai.com/codex/config-schema.json). Edit user `config.toml` or the workspace’s `.codex/config.toml`. Nested workspaces can inherit read-only settings from project directories within the registered root. Files outside that boundary are not previewed. Use **Raw TOML** for integers beyond the form’s exact range. Saving never changes project trust.

For Codex 0.134 or newer, choose **Profile preview → New profile…** in Global Defaults. The first save creates `<name>.config.toml` beside your user file. Use **Reset to base** to remove a profile override. Previewing a profile does not select it at launch or migrate old `[profiles]` tables. A trusted project’s settings take precedence over a profile. In a workspace, selecting a profile changes the preview only; edits always go to the workspace file.

Gemini CLI uses its [published settings schema](https://raw.githubusercontent.com/google-gemini/gemini-cli/main/schemas/settings.schema.json). Edit user or workspace `.gemini/settings.json`. A workspace MCP server replaces the whole inherited server: set the command or URL first. For lists that combine across scopes, edit only the current file’s entries and use **Effective settings** to see the result. The composer button is available when Gemini is configured as an ACP provider in Paseo. Machine defaults and system overrides are read-only; saving does not change folder trust.

Requires Paseo 0.22.1 or newer. Git-based installation and updates require Git and npm on the daemon host. Paseo downloads the plugin’s locked production libraries from the configured npm registry with lifecycle scripts disabled. The plugin does not install coding agents.

The plugin reads and edits runtime configuration files on the daemon host and only allows workspace paths registered with Paseo (rejecting symlinks that escape the workspace). Before the first edit to an existing configuration file, a backup copy is saved under the host cache directory (`$XDG_CACHE_HOME/paseo-provider-settings/backups` or `~/.cache/paseo-provider-settings/backups`) rather than inside your project directory.

If the backup cannot be created or verified, saving stops. If the file changes while you edit raw text, the editor keeps your draft instead of overwriting the newer file. Copy the draft before choosing **Reload from Disk**, then reapply your changes.

To detect installed runtimes and keep schemas current, the daemon runs `<runtime> --version` on detected binaries (and `omp config list` in an isolated temporary directory for OMP) and performs outbound HTTPS `GET` requests to fetch published JSON Schemas from `opencode.ai`, `json.schemastore.org`, `developers.openai.com`, and `raw.githubusercontent.com`. Fetched schemas are cached locally under `$XDG_CACHE_HOME/paseo-provider-settings/schemas` (`~/.cache/paseo-provider-settings/schemas`); cached or bundled schemas are used offline. Schema requests do not include configuration values, workspace files, or credentials.

Form responses mask recognized credential fields; the raw editor shows the stored value. OpenCode’s `{env:VAR_NAME}` and `{file:...}` references remain visible in the form. Verified on desktop web and emulated mobile layouts; native iOS, Android, and Windows host environments have limited testing.
