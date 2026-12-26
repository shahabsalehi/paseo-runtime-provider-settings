import { lstat } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { basename, join, relative } from "node:path";
import type { RuntimeNotice, TargetDescriptor } from "../../shared/contracts";
import { fileExists } from "../atomic-fs";
import { openCodeAgents } from "../resources/agents";
import { JsoncCodec } from "../codecs/jsonc";
import type { FormatCodec } from "../codecs/types";
import opencodeCliSchema from "../schemas/opencode-cli.schema.json" with { type: "json" };
import opencodeConfigSchema from "../schemas/opencode-config.schema.json" with { type: "json" };
import type {
  DiscoveredMarkdownAgent,
  ProviderConfigDriver,
  ResolvedScopeFile,
} from "./types";
import { projectDirectories, resolveWithAncestors, resolveWorkspaceConfigPath } from "./workspace-files";

export const OPENCODE_CONFIG_SCHEMA_URL = "https://opencode.ai/config.json";
export const OPENCODE_CLI_SCHEMA_URL = "https://opencode.ai/v2/cli.json";

const RUNTIME_CONCATENATED_ARRAYS = ["plugins"] as const;

const OPENCODE_TARGETS: readonly TargetDescriptor[] = [
  {
    id: "runtime",
    label: "Runtime & Project (opencode.jsonc)",
    shortLabel: "Runtime (opencode.jsonc)",
    description:
      "Models, custom providers, agents, permissions, MCP servers, LSPs, formatters, and workspace rules used by Paseo and OpenCode sessions.",
    format: "jsonc",
    schemaUrl: OPENCODE_CONFIG_SCHEMA_URL,
    hotReloads: false,
    reloadHint: "Saved. New or reloaded OpenCode sessions will pick up these changes.",
    scopes: [
      {
        id: "global",
        label: "Global Defaults",
        description:
          "Machine-wide defaults (~/.config/opencode/opencode.jsonc). Automatically inherited by all workspaces unless overridden.",
        writable: true,
      },
      {
        id: "workspace",
        label: "Workspace Overrides",
        description:
          "Project-local overrides (<workspace>/opencode.jsonc). Inherits Global settings automatically; only deliberate changes are stored here.",
        writable: true,
      },
      {
        id: "managed",
        label: "Managed Policy",
        description:
          "System administrator policy file. Highest precedence and read-only.",
        writable: false,
      },
    ],
  },
  {
    id: "cli",
    label: "Terminal TUI Only (cli.json)",
    shortLabel: "Terminal TUI Only (cli.json)",
    description:
      "Standalone OpenCode terminal UI preferences (themes, keybinds, diffs, tabs). Global only; does not affect headless Paseo chat sessions.",
    format: "jsonc",
    schemaUrl: OPENCODE_CLI_SCHEMA_URL,
    hotReloads: true,
    reloadHint: "Saved. Standalone OpenCode TUI sessions hot-reload cli.json automatically.",
    scopes: [
      {
        id: "global",
        label: "Global TUI Config",
        description: "Global OpenCode terminal client configuration (~/.config/opencode/cli.json).",
        writable: true,
      },
    ],
  },
];

export interface OpenCodeDriverPathsOptions {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  osPlatform?: NodeJS.Platform;
  managedDirOverride?: string;
}

export class OpenCodeConfigDriver implements ProviderConfigDriver {
  readonly id = "opencode";
  readonly label = "OpenCode";
  readonly description =
    "Open-source coding agent runtime supporting custom AI SDK providers, granular permission rules, MCP servers, LSPs, and custom agents.";
  readonly format = "jsonc" as const;
  readonly targets = OPENCODE_TARGETS;

  private readonly jsoncCodec = new JsoncCodec("jsonc");
  private readonly env: NodeJS.ProcessEnv;
  private readonly homeDir: string;
  private readonly osPlatform: NodeJS.Platform;
  private readonly managedDirOverride?: string;

  constructor(options?: OpenCodeDriverPathsOptions) {
    this.env = options?.env ?? process.env;
    this.homeDir = options?.homeDir ?? homedir();
    this.osPlatform = options?.osPlatform ?? platform();
    this.managedDirOverride = options?.managedDirOverride;
  }

  getCodec(_targetId: string): FormatCodec {
    return this.jsoncCodec;
  }

  getBundledSchema(targetId: string): Record<string, unknown> {
    if (targetId === "cli") {
      return opencodeCliSchema as unknown as Record<string, unknown>;
    }
    return opencodeConfigSchema as unknown as Record<string, unknown>;
  }

  getConcatenatedRootArrays(targetId: string): readonly string[] | undefined {
    return targetId === "runtime" ? RUNTIME_CONCATENATED_ARRAYS : undefined;
  }

  getGlobalConfigDir(): string {
    const xdg = this.env.XDG_CONFIG_HOME?.trim();
    if (xdg && xdg.length > 0) {
      return join(xdg, "opencode");
    }
    return join(this.homeDir, ".config", "opencode");
  }

  getGlobalPrimaryPath(): string {
    return join(this.getGlobalConfigDir(), "opencode.jsonc");
  }

  getWorkspaceConfigHint(): string {
    return "<workspace>/opencode.jsonc (or .opencode/opencode.jsonc)";
  }

  private getManagedCandidatePaths(): string[] {
    if (this.managedDirOverride) {
      return [
        join(this.managedDirOverride, "opencode.jsonc"),
        join(this.managedDirOverride, "opencode.json"),
      ];
    }
    if (this.osPlatform === "darwin") {
      const dir = "/Library/Application Support/opencode";
      return [join(dir, "opencode.jsonc"), join(dir, "opencode.json")];
    }
    if (this.osPlatform === "win32") {
      const progData = this.env.ProgramData || "C:\\ProgramData";
      const dir = join(progData, "opencode");
      return [join(dir, "opencode.jsonc"), join(dir, "opencode.json")];
    }
    return ["/etc/opencode/opencode.jsonc", "/etc/opencode/opencode.json"];
  }

  private async pickGlobalPath(candidates: readonly string[], defaultPath: string) {
    for (const candidate of candidates) {
      const exists = await fileExists(candidate);
      const isLink = await lstat(candidate).then((stat) => stat.isSymbolicLink(), (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return false;
        throw error;
      });
      if (exists || isLink) return { filePath: await resolveWithAncestors(candidate), exists };
    }
    return { filePath: await resolveWithAncestors(defaultPath), exists: false };
  }

  async resolveScopeFiles(input: {
    targetId: string;
    workspacePath?: string | null;
    projectRootPath?: string | null;
  }): Promise<ResolvedScopeFile[]> {
    const globalDir = this.getGlobalConfigDir();

    if (input.targetId === "cli") {
      const cliCandidates = [join(globalDir, "cli.jsonc"), join(globalDir, "cli.json")];
      const resolved = await this.pickGlobalPath(cliCandidates, join(globalDir, "cli.json"));
      return [
        {
          scope: "global",
          label: "Global TUI Config",
          filePath: resolved.filePath,
          exists: resolved.exists,
          writable: true,
        },
      ];
    }

    const names = ["opencode.json", "opencode.jsonc"];
    const out: ResolvedScopeFile[] = [];
    for (const name of names) {
      const candidate = join(globalDir, name);
      const entry = await lstat(candidate).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (!entry?.isFile() && !entry?.isSymbolicLink()) continue;
      const filePath = await resolveWithAncestors(candidate);
      if (!out.some((file) => file.filePath === filePath)) {
        out.push({ scope: "global", label: `Global · ${name}`, filePath, exists: await fileExists(filePath), writable: true });
      }
    }
    if (!out.length) {
      out.push({ scope: "global", label: "Global · opencode.jsonc", filePath: await resolveWithAncestors(this.getGlobalPrimaryPath()), exists: false, writable: true });
    }

    if (input.workspacePath) {
      const workspace = input.workspacePath;
      const dirs = projectDirectories(workspace, input.projectRootPath ?? workspace);
      // OpenCode processes ALL direct files before even the farthest .opencode file.
      const candidates = await Promise.all(["", ".opencode"].flatMap((subdir) =>
        dirs.flatMap((dir) => names.map(async (name): Promise<ResolvedScopeFile> => {
          const candidate = join(dir, subdir, name);
          const filePath = await resolveWorkspaceConfigPath(dir, candidate);
          if (filePath !== candidate) throw new Error("OpenCode project settings must be regular files, not redirected paths.");
          const local = dir === workspace;
          return {
            scope: local ? "workspace" : "project",
            label: relative(workspace, candidate),
            filePath,
            exists: await fileExists(filePath),
            writable: local,
          };
        })),
      ));
      const hasLocal = candidates.some((file) => file.exists && file.writable);
      for (const file of candidates) {
        if (!file.exists && (hasLocal || file.label !== "opencode.jsonc")) continue;
        if (!out.some((prev) => prev.filePath === file.filePath)) out.push(file);
      }
    }

    for (const filePath of this.getManagedCandidatePaths().reverse()) {
      if (await fileExists(filePath)) {
        out.push({ scope: "managed", label: `Managed · ${basename(filePath)}`, filePath, exists: true, writable: false });
      }
    }
    return out;
  }

  discoverMarkdownAgents(input: {
    workspacePath?: string | null; projectRootPath?: string | null;
  }): Promise<DiscoveredMarkdownAgent[]> {
    return openCodeAgents(this.getGlobalConfigDir(), input.workspacePath, input.projectRootPath);
  }

  async collectRuntimeNotices(input: { targetId: string }): Promise<RuntimeNotice[]> {
    const notices: RuntimeNotice[] = [];

    if (input.targetId === "cli") {
      notices.push({
        id: "cli-tui-only",
        severity: "info",
        title: "Standalone Terminal TUI Only",
        message:
          "Settings in cli.json control OpenCode's standalone terminal interface and do not affect headless sessions running inside Paseo.",
      });
      return notices;
    }

    if (this.env.OPENCODE_CONFIG?.trim()) {
      notices.push({
        id: "env-opencode-config",
        severity: "warning",
        title: "OPENCODE_CONFIG Environment Variable Detected",
        message: `The daemon host sets OPENCODE_CONFIG="${this.env.OPENCODE_CONFIG}", which overrides Global defaults before Workspace files merge.`,
      });
    }

    if (this.env.OPENCODE_CONFIG_CONTENT?.trim()) {
      notices.push({
        id: "env-opencode-config-content",
        severity: "warning",
        title: "OPENCODE_CONFIG_CONTENT Runtime Override Active",
        message:
          "The daemon host sets OPENCODE_CONFIG_CONTENT, which injects inline runtime overrides above both Global and Workspace config files.",
      });
    }

    return notices;
  }
}
