import { readdir, realpath } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { join, resolve } from "node:path";
import type { ScopeKind, TargetDescriptor } from "../../shared/contracts";
import { fileExists } from "../atomic-fs";
import { JsoncCodec } from "../codecs/jsonc";
import settingsSchema from "../schemas/claude-settings.schema.json" with { type: "json" };
import type { ConfigMergeRule, ProviderConfigDriver, ResolvedScopeFile } from "./types";
import { resolveWorkspaceConfigPath } from "./workspace-files";

const TARGET: TargetDescriptor = {
  id: "runtime",
  label: "Claude Code settings",
  shortLabel: "Settings (settings.json)",
  description: "Claude Code's user, project, local, and managed settings.",
  format: "json",
  schemaUrl: "https://json.schemastore.org/claude-code-settings.json",
  hotReloads: false,
  reloadHint: "Saved. Claude Code reads settings from disk; settings already in use may need a new session.",
  scopes: [
    { id: "global", label: "Global Defaults", description: "User settings across projects.", writable: true },
    { id: "workspace_local", label: "Local (private)", description: "A private override in .claude/settings.local.json.", writable: true },
    { id: "workspace", label: "Project (shared)", description: "Team settings in .claude/settings.json.", writable: true },
    { id: "managed", label: "Managed Policy", description: "System settings files, read-only.", writable: false },
  ],
};

const codec = new JsoncCodec("json");
const mergeSettings: ConfigMergeRule = (path, scope, value) => {
  if (path[0] === "modelPicker") return scope === "workspace" || scope === "workspace_local" ? "inherit" : "replace";
  if (path[0] === "modelSettings" && path.length === 2) return "replace";
  if (!Array.isArray(value) || path[0] === "fallbackModel" || (scope === "managed" && path[0] === "availableModels")) return undefined;
  return path[0] === "availableModels" ? "union" : "append";
};

async function scopeFile(scope: ScopeKind, filePath: string, writable: boolean): Promise<ResolvedScopeFile> {
  return { scope, filePath, writable, exists: await fileExists(filePath), label: TARGET.scopes.find((item) => item.id === scope)!.label };
}

export class ClaudeConfigDriver implements ProviderConfigDriver {
  readonly id = "claude";
  readonly label = "Claude Code";
  readonly description = "Native settings for your machine, shared projects, and private workspace overrides.";
  readonly format = "json" as const;
  readonly targets = [TARGET];
  private readonly configDir: string;
  private readonly managedDir: string;

  constructor(options: { env?: NodeJS.ProcessEnv; home?: string; managedDir?: string } = {}) {
    const env = options.env ?? process.env;
    const home = options.home ?? homedir();
    this.configDir = env.CLAUDE_CONFIG_DIR ? resolve(env.CLAUDE_CONFIG_DIR) : join(home, ".claude");
    const os = platform();
    this.managedDir = options.managedDir ?? (os === "darwin" ? "/Library/Application Support/ClaudeCode"
      : os === "win32" ? join(env.ProgramFiles || "C:\\Program Files", "ClaudeCode")
      : "/etc/claude-code");
  }

  getCodec() { return codec; }
  getBundledSchema() { return settingsSchema; }
  getMergeRule() { return mergeSettings; }
  getGlobalPrimaryPath() { return join(this.configDir, "settings.json"); }
  getWorkspaceConfigHint() { return "<workspace>/.claude/settings.json or settings.local.json"; }

  async resolveScopeFiles(input: { workspacePath?: string | null }): Promise<ResolvedScopeFile[]> {
    const global = await scopeFile("global", this.getGlobalPrimaryPath(), true);
    if (global.exists) global.filePath = await realpath(global.filePath);
    const files = [global];
    if (input.workspacePath) {
      const workspace = input.workspacePath;
      const directory = await resolveWorkspaceConfigPath(workspace, join(workspace, ".claude"));
      for (const [scope, file] of [["workspace", "settings.json"], ["workspace_local", "settings.local.json"]] as const) {
        files.push(await scopeFile(scope, await resolveWorkspaceConfigPath(workspace, join(directory, file)), true));
      }
    }
    files.push(await scopeFile("managed", join(this.managedDir, "managed-settings.json"), false));
    const dir = join(this.managedDir, "managed-settings.d");
    const names = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const name of names.filter((file) => !file.startsWith(".") && file.endsWith(".json")).sort()) {
      files.push({ ...await scopeFile("managed", join(dir, name), false), label: `Managed Policy · ${name}` });
    }
    return files;
  }

  async collectRuntimeNotices() {
    return [{
      id: "claude-runtime-precedence",
      severity: "info" as const,
      title: "Claude Code runtime settings",
      message: "This preview combines settings files on this host. Command-line overrides, organization policy, and Claude Code’s permission restrictions can also affect a session.",
    }];
  }
}
