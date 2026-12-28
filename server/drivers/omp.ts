import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { RuntimeNotice, TargetDescriptor } from "../../shared/contracts";
import { fileExists } from "../atomic-fs";
import { JsoncCodec } from "../codecs/jsonc";
import { YamlCodec } from "../codecs/yaml";
import { readOmpSettingsSchema } from "./omp-schema";
import type { ConfigMergeRule, ProviderConfigDriver, ResolvedScopeFile } from "./types";
import { resolveWorkspaceConfigPath } from "./workspace-files";

const TARGET: TargetDescriptor = {
  id: "runtime",
  label: "OMP settings (config.yml)",
  shortLabel: "OMP settings (config.yml)",
  description: "Oh My Pi model roles, tools, appearance, and other native settings.",
  format: "yaml",
  schemaUrl: null,
  hotReloads: false,
  reloadHint: "Saved. OMP reads these settings when it starts or reloads configuration.",
  scopes: [
    { id: "global", label: "Global Defaults", description: "Settings for the active OMP profile.", writable: true },
    { id: "workspace", label: "Workspace Overrides", description: "Settings in this workspace’s .omp/config.yml.", writable: true },
  ],
};

const yaml = new YamlCodec();
const legacyJson = new JsoncCodec("json");
const projectRules: ConfigMergeRule = (path, scope, value) => {
  if (scope === "global") return undefined;
  if (path[0] === "modelRoles" && path.length === 2 && value === null) return "inherit";
  if (path[0] === "modelPresets" && path.length === 2) return "replace";
  if (!Array.isArray(value) || !value.length) return undefined;
  const key = path.join(".");
  if (key === "disabledExtensions" || key === "enabledExtensions") return "append";
  if (key === "bash.patterns" || key === "bashInterceptor.patterns" || key === "toolInterceptor.rules") return "prepend";
  return undefined;
};

export class OmpConfigDriver implements ProviderConfigDriver {
  readonly id = "omp";
  readonly label = "OMP (Oh My Pi)";
  readonly description = "Native OMP settings for the active profile and workspace.";
  readonly format = "yaml" as const;
  readonly targets = [TARGET];
  private schema?: Promise<Record<string, unknown>>;
  private readonly env: NodeJS.ProcessEnv;
  private readonly home: string;
  private launchBinary: string | null = null;

  constructor(env: NodeJS.ProcessEnv = process.env, home = homedir()) {
    this.env = env;
    this.home = home;
  }

  getCodec() { return yaml; }
  getMergeRule() { return projectRules; }

  getBundledSchema(_target: string, refresh?: boolean): Promise<Record<string, unknown>> {
    if (refresh) this.schema = undefined;
    return this.schema ??= readOmpSettingsSchema(this.env, this.launchBinary ?? "omp").catch((error: unknown) => {
      this.schema = undefined;
      throw error;
    });
  }

  getGlobalPrimaryPath(): string {
    const profile = (this.env.OMP_PROFILE ?? this.env.PI_PROFILE)?.trim();
    const base = join(this.home, this.env.PI_CONFIG_DIR || ".omp");
    if (profile && profile !== "default" && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(profile) && !profile.endsWith(".")) {
      return join(base, "profiles", profile, "agent", "config.yml");
    }
    const custom = this.env.PI_CODING_AGENT_DIR;
    const agent = custom ? resolve(custom.replace(/^~(?=[/\\]|$)/, this.home)) : join(base, "agent");
    return join(agent, "config.yml");
  }

  getWorkspaceConfigHint() { return "<workspace>/.omp/config.yml"; }
  setLaunchBinary(binary: string | null) { this.launchBinary = binary; }

  async resolveScopeFiles(input: { workspacePath?: string | null }): Promise<ResolvedScopeFile[]> {
    const canonical = this.getGlobalPrimaryPath();
    const alternate = `${canonical.slice(0, -4)}.yaml`;
    const path = !(await fileExists(canonical)) && await fileExists(alternate) ? alternate : canonical;
    const exists = await fileExists(path);
    const result: ResolvedScopeFile[] = [{
      scope: "global", label: "Global Defaults", filePath: exists ? await realpath(path) : path, exists, writable: true,
    }];
    if (!input.workspacePath) return result;
    const root = input.workspacePath;
    const directory = await resolveWorkspaceConfigPath(root, join(root, ".omp"));
    const legacy = await resolveWorkspaceConfigPath(root, join(directory, "settings.json"));
    if (await fileExists(legacy)) {
      result.push({ scope: "workspace_local", label: "Legacy workspace settings", filePath: legacy, exists: true, writable: false, codec: legacyJson });
    }
    const canonicalWorkspace = await resolveWorkspaceConfigPath(root, join(directory, "config.yml"));
    const alternateWorkspace = await resolveWorkspaceConfigPath(root, join(directory, "config.yaml"));
    const workspacePath = !(await fileExists(canonicalWorkspace)) && await fileExists(alternateWorkspace)
      ? alternateWorkspace : canonicalWorkspace;
    const present = await fileExists(workspacePath);
    result.push({ scope: "workspace", label: "Workspace Overrides", filePath: workspacePath, exists: present, writable: true });
    return result;
  }

  collectRuntimeNotices(): Promise<RuntimeNotice[]> {
    return Promise.resolve([{
      id: "omp-runtime-precedence",
      severity: "info",
      title: "OMP runtime settings",
      message: "The preview shows disk settings. OMP can apply environment variables, profile flags, path-scoped rules, overlays, and session settings afterwards.",
    }]);
  }
}
