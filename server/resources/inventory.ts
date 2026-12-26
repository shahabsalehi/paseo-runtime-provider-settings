import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ResourceFile } from "../../shared/resources";
import { readOwnConfigPath } from "../provenance";
import { inspectPath, readDocument, safeSegments, stringList, type Discovery } from "./discovery";
import { containsCredential } from "./forms";
import { packageDirectories, pluginManifest } from "./packages";
import { jsonData, record } from "./records";

type Scope = ResourceFile["scope"];
const moduleFile = (name: string) => /\.[jt]s$/.test(name) && !/\.(?:d|test|spec)\.ts$/.test(name);
const publicName = (name: unknown): name is string => typeof name === "string" && /^[\w@.*:/+-]{1,180}$/.test(name) && !name.includes("://") && !containsCredential(name);
const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return !isAbsolute(rel) && !rel.split(sep).includes("..");
};

async function manifest(path: string) {
  const text = await readDocument(path);
  return text === null ? undefined : jsonData(text);
}

async function components(root: string, data: Record<string, unknown>, provider: string) {
  const labels = new Set<string>();
  const sources = [data, data.omp ?? data.pi, readOwnConfigPath(data, ["extensions", "com.openai"])];
  for (const source of sources) {
    if (!record(source)) continue;
    for (const key of ["skills", "commands", "agents", "hooks", "tools", "extensions", "apps", "themes", "outputStyles", "lspServers"]) {
      if (source[key] !== undefined) labels.add(key);
    }
    if (source.contextFileName) labels.add("instructions");
    if (source.mcpServers) {
      const names = record(source.mcpServers) ? Object.keys(source.mcpServers).filter(publicName) : [];
      labels.add(names.length ? `MCP: ${names.join(", ")}` : "MCP servers");
    }
  }
  const local = provider === "gemini" ? ["commands", "agents", "hooks", "skills", "GEMINI.md"]
    : ["skills", "commands", "agents", "hooks", "tools", "themes", "output-styles", ".mcp.json", "mcp.json"];
  for (const name of local) {
    if (await inspectPath(join(root, name)).catch(() => undefined)) labels.add(name.endsWith("mcp.json") ? "MCP servers" : name);
  }
  return [...labels];
}

export async function discoverInventory(ctx: Discovery) {
  const runtime = ctx.driver.id;
  const seen = new Map<string, ResourceFile>();
  const aliases: string[] = [];
  ctx.notes.push("This is a local inventory, not a list of running plugins. Code, remote catalogs, account settings and installation scripts are not opened.");
  function add(path: string, scope: Scope, group: string, name: string, status: string, details?: string, key = path) {
    const existing = seen.get(key);
    if (existing) return existing;
    const row: ResourceFile = { filePath: path, itemId: key, label: name, scope, group, exists: true, writable: false,
      status: status.startsWith("Disabled") ? "inactive" : "conditional", reason: status, details: details ?? "Dynamic contributions are unverified." };
    seen.set(key, row);
    ctx.files.push(row);
    return row;
  }

  const switches = new Map<string, { enabled: boolean; path: string; scope: Scope }>();
  for (const layer of ctx.layers) {
    const scope = layer.scope === "project" ? "parent" : layer.scope === "workspace" ? "workspace" : layer.scope === "workspace_local" ? "private"
      : layer.scope === "managed" || layer.scope === "system" ? "managed" : "global";
    const data = layer.values;
    if (!data) continue;
    const entries = runtime === "claude" ? data.enabledPlugins : data.plugins;
    if (record(entries) && (runtime === "claude" || runtime === "codex")) {
      for (const [id, value] of Object.entries(entries)) {
        const enabled = record(value) ? value.enabled : value;
        if (typeof enabled === "boolean" && publicName(id)) switches.set(id, { enabled, path: layer.filePath, scope });
      }
    }
    if (runtime !== "opencode" || !Array.isArray(entries)) continue;
    for (const [index, raw] of entries.entries()) {
      const spec = record(raw) ? raw.package : raw;
      if (!publicName(spec)) { ctx.notes.push("A private or unrecognized directive is hidden."); continue; }
      const local = spec.startsWith(".") || isAbsolute(spec);
      if (local) {
        const root = resolve(dirname(layer.filePath), spec);
        const allowed = scope === "global" ? ctx.global : ctx.root;
        if (allowed && inside(allowed, root) && (await inspectPath(root).catch(() => undefined))?.isDirectory()) {
          await openCodePackage(root, scope, `Declared in ${basename(layer.filePath)}`);
          continue;
        }
      }
      add(layer.filePath, scope, "Plugin directives", spec, `${spec.startsWith("-") ? "Disable directive" : "Declared"} · ${basename(layer.filePath)} · position ${index + 1}`,
        "OpenCode applies directives in order. A later directive can change the result. Package options stay private.", `${layer.filePath}#${index}`);
    }
  }

  async function openCodePackage(root: string, scope: Scope, origin: string) {
    if (seen.has(root)) return;
    try {
      const data = await manifest(join(root, "package.json"));
      const parts = (await ctx.directory(root)).filter((entry) => entry.isFile() && /^(?:(?:index|server|tui|rpc)\.(?:tsx?|js)|plugin\.toml)$/.test(entry.name));
      const name = publicName(data?.name) ? data.name : basename(root);
      if (!data && !parts.length && origin === "Discovered") return;
      const info = data?.exports ? "Package exports declared" : parts.length ? `Entry files: ${parts.map((p) => p.name).join(", ")}` : "Unknown entry point";
      add(root, scope, "Local plugins", name, `${origin} · package directory`, `${info}. Plugin IDs and dynamic contributions are unverified.`);
    } catch { add(root, scope, "Local plugins", basename(root), "Unknown · invalid package manifest"); }
  }

  async function modules(dir: string, scope: Scope, kind: "Plugins" | "Extensions" | "Custom tools") {
    for (const entry of await ctx.directory(dir)) {
      if (entry.name.startsWith(".")) continue;
      let path = join(dir, entry.name);
      if (entry.isSymbolicLink()) { aliases.push(path); continue; }
      let id = basename(entry.name, extname(entry.name));
      if (entry.isDirectory()) {
        if (kind === "Plugins") { await openCodePackage(path, scope, "Discovered"); continue; }
        id = entry.name;
        if (kind === "Extensions") {
          try {
            const data = await manifest(join(path, "package.json"));
            const declared = data?.omp ?? data?.pi;
            if (record(declared) && stringList(declared.extensions).length) {
              add(path, scope, kind, publicName(data?.name) ? data.name : id, "Declared by package.json · dynamic entries unverified");
              continue;
            }
          } catch { add(path, scope, kind, id, "Unknown · invalid package manifest"); continue; }
        }
        const nested = await ctx.directory(path);
        const index = (kind === "Custom tools" ? ["index.ts"] : ["index.ts", "index.js"]).find((name) => nested.some((file) => file.name === name && file.isFile()));
        if (!index) continue;
        path = join(path, index);
      } else if (!entry.isFile() || !moduleFile(entry.name)) continue;
      const name = `extension-module:${id}`;
      const disabled = kind === "Extensions" && stringList(ctx.setting("disabledExtensions")).includes(name) && !stringList(ctx.setting("enabledExtensions")).includes(name);
      add(path, scope, kind === "Plugins" ? "Local plugins" : kind, id, `${disabled ? "Disabled by settings" : "Discovered"} · ${basename(path)} · dynamic contributions unverified`);
    }
  }

  if (runtime === "opencode") {
    await modules(join(ctx.global, "plugins"), "global", "Plugins");
    if (!/^(?:1|true)$/i.test(ctx.env.OPENCODE_DISABLE_PROJECT_CONFIG ?? "")) {
      for (const dir of ctx.dirs) await modules(join(dir, ".opencode/plugins"), ctx.scope(dir), "Plugins");
    }
  }
  if (runtime === "omp") {
    for (const dir of [ctx.global, ...(ctx.workspace ? [join(ctx.workspace, ".omp")] : [])]) {
      const scope = dir === ctx.global ? "global" : "workspace";
      await modules(join(dir, "extensions"), scope, "Extensions");
      await modules(join(dir, "tools"), scope, "Custom tools");
    }
    for (const layer of ctx.layers) {
      for (const path of stringList(layer.values?.extensions)) {
        if (!publicName(path)) continue;
        const full = resolve(dirname(layer.filePath), path);
        const existing = seen.get(full);
        if (existing) {
          existing.reason = "Explicitly declared · dynamic contributions unverified";
          existing.status = "conditional";
        } else add(layer.filePath, layer.scope === "global" ? "global" : "workspace", "Extensions", path, "Declared path · not followed", undefined, `${layer.filePath}#${path}`);
      }
    }
  }
  const gemini = runtime === "gemini" ? await manifest(join(ctx.global, "extensions/extension-enablement.json")).catch(() => undefined) : undefined;
  const matched = new Set<string>();
  async function inspect(root: string, path: string, scope: Scope, name: string, market?: string) {
    if (seen.has(root)) return;
    try {
      const data = await manifest(path);
      if (!data || !publicName(data.name)) throw new Error();
      const id = market ? `${name}@${market}` : data.name;
      const bindings = [...switches.keys()].filter((key) => key === id || !market && key.startsWith(`${id}@`));
      for (const key of bindings) matched.add(key);
      const setting = bindings.length === 1 ? switches.get(bindings[0]!) : undefined;
      let enabled = setting?.enabled;
      const overrides = stringList(readOwnConfigPath(gemini, [data.name, "overrides"]));
      const workspace = ctx.workspace?.replaceAll("\\", "/").replace(/\/?$/, "/");
      for (const rule of overrides) {
        const pattern = rule.replace(/^!/, "");
        if (["*", "/*"].includes(pattern) || workspace && (pattern === workspace || pattern.endsWith("*") && workspace.startsWith(pattern.slice(0, -1)))) enabled = !rule.startsWith("!");
      }
      const state = enabled === false ? "Disabled by settings" : enabled === true ? "Enabled in settings" : "Discovered · loading unknown";
      const found = await components(root, data, runtime);
      const details = [found.length ? `Contributions: ${found.join(", ")}` : "No static contributions found.",
        setting && `Setting: ${bindings[0]} in ${basename(setting.path)}`, "Dynamic contributions are unverified."].filter(Boolean).join("\n");
      add(path, scope, "Package manifests", market ? id : data.name, `${state} · ${basename(path)}`, details, root);
    } catch { add(path, scope, "Package manifests", name, "Unknown · invalid manifest", undefined, root); }
  }
  if (runtime === "codex") {
    for (const base of [ctx.home, ...(ctx.root ? [ctx.root] : [])]) {
      const scope = base === ctx.home ? "global" : ctx.scope(base);
      const path = join(base, ".agents/plugins/marketplace.json");
      try {
        const data = await manifest(path);
        if (!data) continue;
        if (!publicName(data.name) || !Array.isArray(data.plugins)) throw new Error();
        add(path, scope, "Local marketplaces", data.name, `Declared · ${data.plugins.length} entries`, "Catalog entries are not proof of installation.");
        for (const plugin of data.plugins) {
          if (!record(plugin) || !publicName(plugin.name) || !record(plugin.source) || plugin.source.source !== "local" || typeof plugin.source.path !== "string") continue;
          const rel = plugin.source.path.replace(/^\.\//, "");
          const root = resolve(base, rel);
          if (!inside(base, root) || !safeSegments(rel.replace(/^\.(codex|agents)\//, "")) ||
            base === ctx.home && !inside(join(ctx.global, "plugins"), root) && !inside(join(ctx.home, ".agents/plugins"), root)) continue;
          const file = await pluginManifest(root, "codex");
          if (file) await inspect(root, file, scope, plugin.name, data.name);
          else add(path, scope, "Package manifests", plugin.name, "Declared · no accessible manifest", undefined, root);
        }
      } catch { add(path, scope, "Local marketplaces", basename(path), "Unknown · invalid manifest"); }
    }
  }
  for await (const pkg of packageDirectories(ctx)) await inspect(pkg.root, pkg.manifest, pkg.scope, pkg.name);
  for (const [name, setting] of switches) {
    if (!matched.has(name)) add(setting.path, setting.scope, "Plugin settings", name, setting.enabled ? "Declared · no matching manifest" : "Disabled by settings", undefined, `${setting.path}#${name}`);
  }
  await ctx.markAliases(aliases);
}
