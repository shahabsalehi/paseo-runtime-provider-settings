import { realpath } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { JsonPathSegment, TargetDescriptor } from "../../shared/contracts";
import { fileExists } from "../atomic-fs";
import { JsoncCodec } from "../codecs/jsonc";
import schema from "../schemas/gemini-settings.schema.json" with { type: "json" };
import type { ConfigMergeRule, ProviderConfigDriver, ResolvedScopeFile } from "./types";
import { resolveWorkspaceConfigPath } from "./workspace-files";

const TARGET: TargetDescriptor = {
  id: "runtime",
  label: "Gemini CLI configuration (settings.json)",
  shortLabel: "Gemini CLI settings (settings.json)",
  description: "Gemini CLI user defaults, project overrides, and read-only system settings.",
  format: "jsonc",
  schemaUrl: schema.$id,
  hotReloads: false,
  reloadHint: "Saved. Start a new Gemini CLI session to apply these settings.",
  scopes: [
    { id: "system", label: "System Defaults", description: "Read-only machine defaults.", writable: false },
    { id: "global", label: "Global Defaults", description: "Settings in ~/.gemini/settings.json.", writable: true },
    { id: "workspace", label: "Workspace Overrides", description: "Project settings in .gemini/settings.json.", writable: true },
    { id: "managed", label: "System Overrides", description: "Read-only administrator settings.", writable: false },
  ],
};

// The published schema describes value types but omits layer merge strategies.
// Matches settingsSchema.ts for Gemini CLI v0.74.1.
const LIST_MERGES: Record<string, "append" | "union"> = {
  "context.includeDirectories": "append",
  policyPaths: "union",
  adminPolicyPaths: "union",
  "context.fileFiltering.customIgnoreFilePaths": "union",
  "tools.exclude": "union",
  "advanced.excludedEnvVars": "union",
  "extensions.disabled": "union",
  "extensions.workspacesWithMigrationNudge": "union",
  "skills.disabled": "union",
  "hooksConfig.disabled": "union",
};
const merge: ConfigMergeRule = (path) => {
  if (path[0] === "mcpServers" && path.length === 2) return "replace";
  if (path[0] === "hooks" && path.length === 2) return "append";
  const key = path.join(".");
  return Object.hasOwn(LIST_MERGES, key) ? LIST_MERGES[key] : undefined;
};
const codec = new JsoncCodec("jsonc", false);

export class GeminiConfigDriver implements ProviderConfigDriver {
  readonly id = "gemini";
  readonly label = "Gemini CLI";
  readonly description = "Native settings for Gemini CLI, including Paseo’s Gemini ACP provider.";
  readonly format = "jsonc" as const;
  readonly targets = [TARGET];
  private readonly globalFile: string;
  private readonly defaultsFile: string;
  private readonly systemFile: string;

  constructor(options: { env?: NodeJS.ProcessEnv; home?: string } = {}) {
    const env = options.env ?? process.env;
    const systemDir = platform() === "win32" ? join(env.ProgramData || "C:\\ProgramData", "gemini-cli")
      : platform() === "darwin" ? "/Library/Application Support/GeminiCli" : "/etc/gemini-cli";
    this.globalFile = join(options.home ?? homedir(), ".gemini", "settings.json");
    this.systemFile = resolve(env.GEMINI_CLI_SYSTEM_SETTINGS_PATH || join(systemDir, "settings.json"));
    this.defaultsFile = resolve(env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH || join(dirname(this.systemFile), "system-defaults.json"));
  }

  getCodec() { return codec; }
  getBundledSchema() { return schema; }
  getMergeRule() { return merge; }
  getGlobalPrimaryPath() { return this.globalFile; }
  getManagedDirectory() { return dirname(this.systemFile); }
  getWorkspaceConfigHint() { return "<workspace>/.gemini/settings.json"; }

  validateWrite(data: Record<string, unknown>, path?: readonly JsonPathSegment[]) {
    if (path && path[0] !== "mcpServers") return;
    if (!data.mcpServers || typeof data.mcpServers !== "object") return;
    // Gemini replaces a named server, not just the edited field. Never copy a
    // global command, environment or credentials into a shared file to fill it in.
    for (const [name, server] of Object.entries(data.mcpServers)) {
      if (path?.[1] !== undefined && path[1] !== name) continue;
      if (!["command", "url", "httpUrl", "tcp"].some((key) =>
        typeof server?.[key] === "string" && server[key].trim().length > 0)) {
        throw new Error("Gemini replaces the complete MCP server. Set its command, URL, HTTP URL or TCP transport first, or reset the whole server.");
      }
    }
  }

  async resolveScopeFiles(input: { workspacePath?: string | null }): Promise<ResolvedScopeFile[]> {
    const files: ResolvedScopeFile[] = [];
    if (await fileExists(this.defaultsFile)) {
      files.push({ scope: "system", label: "System Defaults", filePath: this.defaultsFile, exists: true, writable: false });
    }
    const exists = await fileExists(this.globalFile);
    files.push({ scope: "global", label: "Global Defaults", filePath: exists ? await realpath(this.globalFile) : this.globalFile, exists, writable: true });
    if (input.workspacePath) {
      const root = input.workspacePath;
      const directory = await resolveWorkspaceConfigPath(root, join(root, ".gemini"));
      const filePath = await resolveWorkspaceConfigPath(root, join(directory, "settings.json"));
      files.push({ scope: "workspace", label: "Workspace Overrides", filePath, exists: await fileExists(filePath), writable: true });
    }
    if (await fileExists(this.systemFile)) {
      files.push({ scope: "managed", label: "System Overrides", filePath: this.systemFile, exists: true, writable: false });
    }
    return files;
  }

  async collectRuntimeNotices() {
    return [{
      id: "gemini-workspace-trust",
      severity: "info" as const,
      title: "Gemini CLI only applies workspace settings in trusted folders",
      message: "Saving here does not change folder trust. This preview shows the disk layers before environment expansion and does not include session flags or remote admin policies.",
    }];
  }
}
