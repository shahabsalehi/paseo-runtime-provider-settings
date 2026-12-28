import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { TargetDescriptor } from "../../shared/contracts";
import { fileExists } from "../atomic-fs";
import { JsoncCodec } from "../codecs/jsonc";
import mcpSchema from "../schemas/pi-mcp.schema.json" with { type: "json" };
import modelsSchema from "../schemas/pi-models.schema.json" with { type: "json" };
import settingsSchema from "../schemas/pi-settings.schema.json" with { type: "json" };
import type { ConfigMergeRule, ProviderConfigDriver, ResolvedScopeFile } from "./types";
import { resolveWorkspaceConfigPath } from "./workspace-files";

const TARGETS: TargetDescriptor[] = [
  {
    id: "runtime",
    label: "Pi settings (settings.json)",
    shortLabel: "Pi settings",
    description: "Pi model defaults, tools, compaction and terminal preferences.",
    format: "json",
    schemaUrl: settingsSchema.$id,
    hotReloads: false,
    reloadHint: "Saved. Start a new Pi session or run /reload in Pi to apply these settings.",
    scopes: [
      { id: "global", label: "Global Defaults", description: "Settings in ~/.pi/agent/settings.json.", writable: true },
      { id: "workspace", label: "Workspace Overrides", description: "Trusted project settings in .pi/settings.json.", writable: true },
    ],
  },
  {
    id: "mcp",
    label: "Pi MCP servers (mcp.json)",
    shortLabel: "Pi MCP servers",
    description: "Local and remote MCP servers available to Pi.",
    format: "json",
    schemaUrl: mcpSchema.$id,
    hotReloads: false,
    reloadHint: "Saved. Run /reload in Pi to reload MCP configuration.",
    scopes: [
      { id: "global", label: "Global MCP servers", description: "MCP servers in ~/.pi/agent/mcp.json.", writable: true },
      { id: "workspace", label: "Workspace MCP servers", description: "Trusted project MCP servers in .pi/mcp.json.", writable: true },
    ],
  },
  {
    id: "models",
    label: "Pi custom models (models.json)",
    shortLabel: "Pi custom models",
    description: "Custom model providers for Pi.",
    format: "json",
    schemaUrl: modelsSchema.$id,
    hotReloads: false,
    reloadHint: "Saved. Start a new Pi session or run /reload to apply custom models.",
    scopes: [
      { id: "global", label: "Global models", description: "Custom model providers in ~/.pi/agent/models.json.", writable: true },
    ],
  },
];

const codec = new JsoncCodec("json");
const mergeSettings: ConfigMergeRule = (path, scope, value) => {
  // These account and host settings are intentionally not overridden by a workspace.
  if (scope === "workspace" && path.length === 1 &&
      ["defaultProjectTrust", "httpProxy", "selfUpdateCommand", "cacheWarming", "deviceId"].includes(String(path[0]))) {
    return "inherit";
  }
  // Pi combines resource lists across scopes; +/- defaultTools entries modify the inherited list.
  if (path.length === 1 && ["packages", "extensions", "skills", "prompts", "themes"].includes(String(path[0]))) return "append";
  if (path.length === 1 && path[0] === "defaultTools" && Array.isArray(value)) {
    return value.every((entry) => typeof entry === "string" && /^[+-]/.test(entry)) ? "append" : "replace";
  }
  return undefined;
};

export class PiConfigDriver implements ProviderConfigDriver {
  readonly id = "pi";
  readonly label = "Pi";
  readonly description = "Native settings for Pi, including model defaults, tools, custom models and trusted project overrides.";
  readonly format = "json" as const;
  readonly targets = TARGETS;
  readonly binaryNames = ["pi"];
  private readonly agentDir: string;

  constructor(options: { env?: NodeJS.ProcessEnv; home?: string } = {}) {
    const env = options.env ?? process.env;
    const home = options.home ?? env.HOME ?? homedir();
    this.agentDir = env.PI_CODING_AGENT_DIR
      ? resolve(env.PI_CODING_AGENT_DIR.replace(/^~(?=[/\\]|$)/, home))
      : join(home, ".pi", "agent");
  }

  getCodec() { return codec; }
  getBundledSchema(targetId: string) {
    if (targetId === "mcp") return mcpSchema;
    if (targetId === "models") return modelsSchema;
    if (targetId === "runtime") return settingsSchema;
    throw new Error(`Unknown Pi settings target: ${targetId}`);
  }
  getMergeRule(targetId: string) { return targetId === "runtime" ? mergeSettings : undefined; }
  getGlobalPrimaryPath() { return join(this.agentDir, "settings.json"); }
  getWorkspaceConfigHint() { return "<workspace>/.pi/settings.json"; }

  async resolveScopeFiles(input: { targetId: string; workspacePath?: string | null }): Promise<ResolvedScopeFile[]> {
    if (!TARGETS.some((target) => target.id === input.targetId)) throw new Error(`Unknown Pi settings target: ${input.targetId}`);
    const filename = input.targetId === "runtime" ? "settings.json" : input.targetId === "mcp" ? "mcp.json" : "models.json";
    const global = join(this.agentDir, filename);
    const exists = await fileExists(global);
    const files: ResolvedScopeFile[] = [{
      scope: "global",
      label: input.targetId === "runtime" ? "Global Defaults" : input.targetId === "mcp" ? "Global MCP servers" : "Global models",
      filePath: exists ? await realpath(global) : global,
      exists,
      writable: true,
    }];
    if (!input.workspacePath || input.targetId === "models") return files;
    const root = input.workspacePath;
    const directory = await resolveWorkspaceConfigPath(root, join(root, ".pi"));
    const filePath = await resolveWorkspaceConfigPath(root, join(directory, filename));
    files.push({
      scope: "workspace",
      label: input.targetId === "runtime" ? "Workspace Overrides" : "Workspace MCP servers",
      filePath,
      exists: await fileExists(filePath),
      writable: true,
    });
    return files;
  }

  async collectRuntimeNotices() {
    return [{
      id: "pi-workspace-trust",
      severity: "info" as const,
      title: "Pi loads project settings only in trusted folders",
      message: "Saving here does not grant project trust. Pi can also apply CLI flags and environment overrides.",
    }];
  }
}
