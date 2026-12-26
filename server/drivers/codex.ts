import { lstat, readdir, realpath } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ProfileNameSchema, type JsonPathSegment, type ScopeKind, type TargetDescriptor } from "../../shared/contracts";
import { fileExists } from "../atomic-fs";
import { TomlCodec } from "../codecs/toml";
import schema from "../schemas/codex-config.schema.json" with { type: "json" };
import type { ProviderConfigDriver, ResolvedScopeFile } from "./types";
import { resolveWithAncestors, resolveWorkspaceConfigPath } from "./workspace-files";

const TARGET: TargetDescriptor = {
  id: "runtime",
  label: "Codex configuration (config.toml)",
  shortLabel: "Codex config (config.toml)",
  description: "Codex user defaults and trusted-project overrides.",
  format: "toml",
  schemaUrl: "https://developers.openai.com/codex/config-schema.json",
  hotReloads: false,
  reloadHint: "Saved. Start a new Codex session to apply these settings.",
  scopes: [
    { id: "global", label: "Global Defaults", description: "Defaults in your CODEX_HOME config.toml.", writable: true },
    { id: "workspace", label: "Workspace Overrides", description: "Project settings in .codex/config.toml.", writable: true },
  ],
};

const codec = new TomlCodec();

export class CodexConfigDriver implements ProviderConfigDriver {
  readonly id = "codex";
  readonly label = "Codex";
  readonly description = "Native TOML settings for Codex on this host.";
  readonly format = "toml" as const;
  readonly targets = [TARGET];
  private readonly configHome: string;
  private readonly systemFile: string | null;

  constructor(options: { env?: NodeJS.ProcessEnv; home?: string; systemFile?: string | null } = {}) {
    const home = options.home ?? homedir();
    const env = options.env ?? process.env;
    this.configHome = env.CODEX_HOME ? resolve(env.CODEX_HOME) : join(home, ".codex");
    this.systemFile = options.systemFile === undefined
      ? platform() === "win32" ? null : "/etc/codex/config.toml"
      : options.systemFile;
  }

  getCodec() { return codec; }
  getBundledSchema() { return schema; }
  getGlobalPrimaryPath() { return join(this.configHome, "config.toml"); }
  getManagedDirectory() {
    return this.systemFile ? dirname(this.systemFile) : platform() === "win32" ? join(process.env.ProgramData || "C:\\ProgramData", "OpenAI", "Codex") : undefined;
  }
  getWorkspaceConfigHint() { return "<workspace>/.codex/config.toml"; }

  async listProfiles() {
    const entries = await readdir(this.configHome, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const suffix = ".config.toml";
    return entries.flatMap((entry) => {
      if (!entry.isFile() || !entry.name.endsWith(suffix)) return [];
      const name = entry.name.slice(0, -suffix.length);
      return ProfileNameSchema.safeParse(name).success ? [name] : [];
    }).sort();
  }

  validateWrite(data: Record<string, unknown>, _path: readonly JsonPathSegment[] | undefined, scope: ScopeKind) {
    if (scope === "profile" && ["profile", "profiles", "projects"].some((key) => Object.hasOwn(data, key))) {
      throw new Error("Use top-level profile settings only. Leave legacy profiles and project trust in the base file.");
    }
  }

  async resolveScopeFiles(input: { workspacePath?: string | null; projectRootPath?: string | null; profileName?: string }): Promise<ResolvedScopeFile[]> {
    const global = this.getGlobalPrimaryPath();
    const exists = await fileExists(global);
    const files: ResolvedScopeFile[] = [];
    if (this.systemFile && await fileExists(this.systemFile)) {
      files.push({ scope: "system", label: "System Defaults", filePath: this.systemFile, exists: true, writable: false });
    }
    files.push({ scope: "global", label: "Global · config.toml", filePath: exists ? await realpath(global) : global, exists, writable: true });
    if (input.profileName !== undefined) {
      const name = ProfileNameSchema.parse(input.profileName);
      const filePath = join(await resolveWithAncestors(this.configHome), `${name}.config.toml`);
      const file = await lstat(filePath).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      if ((file && !file.isFile()) || files.some((other) => other.filePath === filePath)) {
        throw new Error("Select a regular, separate Codex profile file.");
      }
      files.push({ scope: "profile", label: `${name}.config.toml`, filePath, exists: Boolean(file), writable: !input.workspacePath });
    }
    if (input.workspacePath) {
      const root = await realpath(input.workspacePath);
      const directory = await resolveWorkspaceConfigPath(root, join(root, ".codex"));
      const filePath = await resolveWorkspaceConfigPath(root, join(directory, "config.toml"));
      if (input.projectRootPath) {
        const boundary = await realpath(input.projectRootPath);
        const rel = relative(boundary, root);
        if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
          throw new Error("Project root must contain the selected workspace.");
        }
        const ancestors: string[] = [];
        let current = root;
        while (current !== boundary) {
          const marker = await lstat(join(current, ".git")).then(() => true, (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return false;
            throw error;
          });
          if (marker) break;
          current = dirname(current);
          ancestors.push(current);
        }
        for (const ancestor of ancestors.reverse()) {
          const candidate = await resolveWorkspaceConfigPath(boundary, join(ancestor, ".codex", "config.toml"));
          if (candidate !== filePath && candidate !== files.find((file) => file.scope === "global")?.filePath && await fileExists(candidate)) {
            files.push({ scope: "project", label: `Project Defaults (${ancestor})`, filePath: candidate, exists: true, writable: false });
          }
        }
      }
      files.push({ scope: "workspace", label: "Workspace Overrides", filePath, exists: await fileExists(filePath), writable: true });
    }
    return files;
  }

  async collectRuntimeNotices() {
    return [{
      id: "codex-workspace-trust",
      severity: "info" as const,
      title: "Codex only loads project settings for trusted projects",
      message: "Saving here does not change project trust. Preview includes only registered project folders. CLI flags, admin requirements and session overrides may change what Codex applies. Codex 0.134+ uses separate profile files, not the old [profiles] table.",
    }];
  }
}
