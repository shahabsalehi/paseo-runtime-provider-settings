import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { TargetDescriptor } from "../../shared/contracts";
import { fileExists } from "../atomic-fs";
import { JsoncCodec } from "../codecs/jsonc";
import mcpSchema from "../schemas/antigravity-mcp.schema.json" with { type: "json" };
import settingsSchema from "../schemas/antigravity-settings.schema.json" with { type: "json" };
import type { ProviderConfigDriver, ResolvedScopeFile } from "./types";
import { resolveWorkspaceConfigPath } from "./workspace-files";

const TARGETS: TargetDescriptor[] = [
  {
    id: "runtime",
    label: "Antigravity CLI settings (settings.json)",
    shortLabel: "Antigravity settings",
    description: "Antigravity CLI modes, permissions, appearance, terminal display and custom models.",
    format: "json",
    schemaUrl: settingsSchema.$id,
    hotReloads: false,
    reloadHint: "Saved. Antigravity CLI reads settings.json at startup; start a new CLI session to apply it.",
    scopes: [
      { id: "global", label: "Global Defaults", description: "Settings in ~/.gemini/antigravity-cli/settings.json.", writable: true },
    ],
  },
  {
    id: "mcp",
    label: "Antigravity MCP servers (mcp_config.json)",
    shortLabel: "Antigravity MCP servers",
    description: "Global and trusted workspace MCP server definitions.",
    format: "json",
    schemaUrl: mcpSchema.$id,
    hotReloads: false,
    reloadHint: "Saved. Run /mcp in Antigravity CLI to reload server settings.",
    scopes: [
      { id: "global", label: "Global MCP servers", description: "MCP servers in ~/.gemini/config/mcp_config.json.", writable: true },
      { id: "workspace", label: "Workspace MCP servers", description: "Trusted project MCP servers in .agents/mcp_config.json.", writable: true },
    ],
  },
];

const codec = new JsoncCodec("json");

export class AntigravityConfigDriver implements ProviderConfigDriver {
  readonly id = "antigravity";
  readonly label = "Antigravity CLI";
  readonly description = "Native Antigravity CLI settings, MCP servers and project customizations.";
  readonly format = "json" as const;
  readonly targets = TARGETS;
  readonly binaryNames = ["agy", "agy-paseo-acp"];
  private readonly home: string;
  private readonly settingsFile: string;
  private readonly configDir: string;

  constructor(options: { env?: NodeJS.ProcessEnv; home?: string } = {}) {
    const env = options.env ?? process.env;
    this.home = options.home ?? env.HOME ?? homedir();
    this.settingsFile = join(this.home, ".gemini", "antigravity-cli", "settings.json");
    this.configDir = join(this.home, ".gemini", "config");
  }

  getCodec() { return codec; }
  getBundledSchema(targetId: string) {
    if (targetId === "runtime") return settingsSchema;
    if (targetId === "mcp") return mcpSchema;
    throw new Error(`Unknown Antigravity settings target: ${targetId}`);
  }
  getGlobalPrimaryPath() { return this.settingsFile; }
  getWorkspaceConfigHint() { return "<workspace>/.agents/mcp_config.json"; }

  async resolveScopeFiles(input: { targetId: string; workspacePath?: string | null }): Promise<ResolvedScopeFile[]> {
    if (!TARGETS.some((target) => target.id === input.targetId)) throw new Error(`Unknown Antigravity settings target: ${input.targetId}`);
    if (input.targetId === "runtime") {
      const exists = await fileExists(this.settingsFile);
      return [{ scope: "global", label: "Global Defaults", filePath: exists ? await realpath(this.settingsFile) : this.settingsFile,
        exists, writable: true }];
    }
    const global = join(this.configDir, "mcp_config.json");
    const exists = await fileExists(global);
    const files: ResolvedScopeFile[] = [{ scope: "global", label: "Global MCP servers",
      filePath: exists ? await realpath(global) : global, exists, writable: true }];
    if (!input.workspacePath) return files;
    const root = input.workspacePath;
    const directory = await resolveWorkspaceConfigPath(root, join(root, ".agents"));
    const filePath = await resolveWorkspaceConfigPath(root, join(directory, "mcp_config.json"));
    files.push({ scope: "workspace", label: "Workspace MCP servers", filePath,
      exists: await fileExists(filePath), writable: true });
    return files;
  }

  async collectRuntimeNotices() {
    return [{
      id: "antigravity-customizations",
      severity: "info" as const,
      title: "Antigravity project customizations require workspace trust",
      message: "CLI settings are global. Workspace MCP servers, skills, rules and hooks live under .agents; saving does not grant project trust or run a hook.",
    }];
  }
}
