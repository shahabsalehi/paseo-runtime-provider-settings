import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import type { ResourceFile, ResourceLocation } from "../../shared/resources";
import type { ProviderConfigDriver, ResolvedScopeFile } from "../drivers/types";
import { projectDirectories, resolveWithAncestors } from "../drivers/workspace-files";
import { mergeScopedLayers, readOwnConfigPath } from "../provenance";

export const maxDocumentBytes = 512 * 1024;

export async function inspectPath(path: string) {
  if (await resolveWithAncestors(path) !== path) throw new Error("Redirected file or folder");
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
}

export async function readDocument(path: string, headerOnly = false) {
  const stat = await inspectPath(path);
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxDocumentBytes) throw new Error("Not a single, editable text file under 512 KiB.");
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const actual = await handle.stat();
    if (actual.ino !== stat.ino || actual.dev !== stat.dev || actual.size !== stat.size) throw new Error("File changed while opening.");
    if (headerOnly) {
      const prefix = Buffer.alloc(Math.min(actual.size, 16384));
      const { bytesRead } = await handle.read(prefix, 0, prefix.length, 0);
      return prefix.toString("utf8", 0, bytesRead);
    }
    const bytes = await handle.readFile();
    if (bytes.includes(0) || bytes.length > maxDocumentBytes) throw new Error("Expected a UTF-8 text file under 512 KiB.");
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } finally { await handle.close(); }
}

export function stringList(value: unknown): string[] {
  return typeof value === "string" ? [value] : Array.isArray(value) ? value.filter((s): s is string => typeof s === "string") : [];
}

/** Never turn a runtime setting or a user-supplied folder into a filesystem browser. */
export function safeSegments(value: string) {
  return value.split(/[\\/]/).every((part) => /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(part) && !/[. ]$/.test(part));
}

export class Discovery {
  readonly files: ResourceFile[] = [];
  readonly notes: string[] = [];
  readonly global: string;
  readonly dirs: string[];
  readonly workspace?: string;
  readonly root?: string;
  readonly driver: ProviderConfigDriver;
  readonly location: ResourceLocation;
  readonly home: string;
  readonly env: NodeJS.ProcessEnv;
  layers: (ResolvedScopeFile & { values?: Record<string, unknown> })[] = [];
  settings: Record<string, unknown> = {};
  userSettings: Record<string, unknown> = {};
  managed?: string;
  creator?: { directory: string; label: string; example: string };

  constructor(location: ResourceLocation, driver: ProviderConfigDriver, home: string, env: NodeJS.ProcessEnv,
    workspace?: { workspacePath: string; projectRootPath: string }) {
    this.location = location;
    this.driver = driver;
    this.home = home;
    this.env = env;
    this.global = driver.id === "antigravity" ? join(home, ".gemini", "config") : dirname(driver.getGlobalPrimaryPath());
    this.managed = driver.getManagedDirectory?.();
    this.workspace = workspace?.workspacePath;
    this.root = workspace?.projectRootPath;
    this.dirs = workspace ? projectDirectories(workspace.workspacePath, workspace.projectRootPath) : [];
  }

  async loadSettings() {
    this.layers = await this.driver.resolveScopeFiles({ targetId: "runtime", workspacePath: this.workspace,
      projectRootPath: this.root, profileName: this.location.profileName });
    const values = [];
    for (const layer of this.layers) {
      if ((layer.scope === "managed" || layer.scope === "system") && !this.managed) this.managed = dirname(layer.filePath);
      if (!layer.exists) continue;
      try {
        const source = await readDocument(layer.filePath);
        if (!source) continue;
        const parsed = (layer.codec ?? this.driver.getCodec("runtime")).parse(source);
        if (parsed.errors.length) throw new Error("Invalid configuration");
        layer.values = parsed.data;
        values.push({ scope: layer.scope, values: parsed.data });
      } catch {
        this.notes.push(`Cannot use ${layer.label} for discovery. Check the settings file.`);
      }
    }
    const rule = this.driver.getMergeRule?.("runtime");
    this.userSettings = mergeScopedLayers(values.filter(({ scope }) => scope !== "workspace" && scope !== "project" && scope !== "workspace_local"), undefined, rule).effectiveConfig;
    this.settings = mergeScopedLayers(values, this.driver.getConcatenatedRootArrays?.("runtime"), rule).effectiveConfig;
  }

  setting(...keys: string[]) { return readOwnConfigPath(this.settings, keys); }

  scope(dir: string): ResourceFile["scope"] {
    return dir === this.workspace ? "workspace" : dir === this.global ? "global" : "parent";
  }

  async directory(path: string) {
    try {
      const stat = await inspectPath(path);
      if (!stat) return [];
      if (stat.isDirectory()) return (await readdir(path, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    } catch { /* Report the unresolved source without following it. */ }
    this.notes.push(`Skipped inaccessible or linked folder: ${basename(path)}.`);
    return [];
  }

  async add(path: string, scope: ResourceFile["scope"], reason: string, options: {
    create?: boolean; readOnly?: boolean; status?: ResourceFile["status"]; label?: string;
  } = {}): Promise<ResourceFile | undefined> {
    if (this.files.some((f) => f.filePath === path)) return;
    const label = options.label ?? (this.workspace && scope !== "global" && scope !== "managed"
      ? relative(this.workspace, path) : basename(path));
    let stat;
    try { stat = await inspectPath(path); }
    catch { this.notes.push(`Skipped inaccessible or linked file: ${label}.`); return; }
    const writable = !options.readOnly && (scope === "global" ? !this.workspace : scope === "workspace" || scope === "private");
    if (!stat && !(options.create && writable)) return;
    if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.size > maxDocumentBytes)) {
      this.notes.push(`Skipped ${label}: requires a single regular file up to 512 KiB.`);
      return;
    }
    const file: ResourceFile = { filePath: path, label, scope, reason, exists: Boolean(stat), writable,
      status: stat ? options.status ?? "included" : "new" };
    this.files.push(file);
    return file;
  }

  async offer(directory: string, label: string, example: string, filename: (name: string) => string, reason: string) {
    this.creator = { directory, label, example };
    const name = this.location.newName;
    if (!name) return;
    const parts = this.location.kind === "commands" && this.driver.id !== "omp" ? name.split("/") : [name];
    if (name.length > 64 || parts.some((part) => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(part)) ||
      (this.driver.id === "claude" && ["synced", "anthropic-skills"].includes(parts[0]!))) {
      throw new Error("Choose a short name using lowercase words and hyphens, for example " + example + ".");
    }
    const path = join(directory, filename(name));
    if (this.files.some((f) => f.filePath === path)) return;
    const candidate = await this.add(path, this.workspace ? "workspace" : "global", reason, { create: true, label: name });
    if (!candidate || candidate.exists) throw new Error("Choose a different name. The destination is unavailable.");
  }

  async markAliases(paths: string[]) {
    for (const path of paths) {
      // Only annotate a target already discovered from an approved, non-linked native root.
      const target = await resolveWithAncestors(path).catch(() => undefined);
      const original = this.files.find((f) => f.filePath === target);
      if (original) original.reason += ` · Also linked from ${path}`;
      else this.notes.push("Skipped a link outside the discovered files.");
    }
  }

  async withinMarkers(markers: string[], onlyCurrentIfMissing: boolean) {
    for (let i = this.dirs.length - 1; i >= 0; i--) {
      for (const name of markers) {
        if (!/^[\w.-]+$/.test(name) || name === "." || name === "..") continue;
        const found = await lstat(join(this.dirs[i]!, name)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        });
        if (found) return this.dirs.slice(i);
      }
    }
    return onlyCurrentIfMissing || !markers.length ? this.dirs.slice(-1) : this.dirs;
  }

  async nearestOmp() {
    for (const dir of this.dirs.slice().reverse()) {
      if ((await this.directory(join(dir, ".omp"))).length) return dir;
    }
  }
}
