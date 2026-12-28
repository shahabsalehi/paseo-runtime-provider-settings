import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ResourceFile, ResourceLocation } from "../../shared/resources";
import { JsoncCodec } from "../codecs/jsonc";
import { TomlCodec } from "../codecs/toml";
import { inspectPath, type Discovery } from "./discovery";
import { containsCredential, field, type FileForm } from "./forms";
import { packageDirectories } from "./packages";
import { json, jsonData, record, records } from "./records";

const toml = new TomlCodec();
const jsonc = new JsoncCodec("jsonc", false);
const secret = (value: string) => containsCredential(value) || /--(?:token|secret|password|api[-_]?key|authorization)(?:\s|=)/i.test(value);

type Handler = {
  event: string; matcher: string; type: string; action?: string; timeout?: number; private: boolean; disabled?: boolean;
  path: (string | number)[]; key?: string;
};

function parse(text: string, filePath: string, provider: string) {
  const codec = filePath.endsWith(".toml") ? toml : provider === "gemini" ? jsonc : json;
  const { data, errors } = codec instanceof TomlCodec ? codec.parse(text) : { data: jsonData(text, codec), errors: [] };
  if (errors.length || (data.hooks !== undefined && !record(data.hooks))) throw new Error("Check the hooks object in the source file.");
  const handlers = new Map<string, Handler>();
  if (provider === "antigravity") {
    const lifecycle = new Set(["SessionStart", "PreToolUse", "PostToolUse", "PreInvocation", "PostInvocation", "Stop"]);
    for (const [name, definition] of Object.entries(data)) {
      if (name === "$schema") continue;
      if (!record(definition)) throw new Error("Expected named Antigravity hook definitions.");
      const disabled = definition.enabled === false;
      for (const [event, raw] of Object.entries(definition)) {
        if (event === "enabled" || !lifecycle.has(event)) continue;
        if (!Array.isArray(raw)) throw new Error("Expected an Antigravity hook list.");
        const grouped = event === "PreToolUse" || event === "PostToolUse";
        const groups = grouped ? raw.map((group, index) => {
          if (!record(group) || !Array.isArray(group.hooks)) throw new Error("Expected a matcher group with hooks.");
          return { matcher: typeof group.matcher === "string" ? group.matcher : "All matches", hooks: group.hooks,
            path: [name, event, index, "hooks"] as (string | number)[] };
        }) : [{ matcher: "All matches", hooks: raw, path: [name, event] as (string | number)[] }];
        for (const [g, group] of groups.entries()) {
          for (const [i, hook] of group.hooks.entries()) {
            if (!record(hook)) throw new Error("Expected an Antigravity hook handler.");
            if (hook.type !== undefined && hook.type !== "command") throw new Error("Unsupported Antigravity hook handler type.");
            const command = hook.command;
            if (typeof command !== "string" || !command.trim()) throw new Error("Missing Antigravity hook command.");
            const timeout = hook.timeout;
            if (timeout !== undefined && (typeof timeout !== "number" || timeout <= 0)) throw new Error("Invalid timeout.");
            const path = grouped ? [...group.path, i] : [...group.path, i];
            const key = JSON.stringify([name, event, g, i]);
            handlers.set(key, { event, type: "command", key: "command", action: command, timeout, matcher: group.matcher,
              path, disabled, private: secret(JSON.stringify(hook)) || secret(group.matcher) });
          }
        }
      }
    }
    return { handlers, codec };
  }
  for (const [event, groups] of Object.entries(data.hooks ?? {})) {
    if (!Array.isArray(groups) || !/^[a-zA-Z][\w-]*$/.test(event)) continue;
    for (const [g, group] of groups.entries()) {
      if (!record(group) || !Array.isArray(group.hooks)) throw new Error("Expected a list of hook handlers.");
      const matcher = typeof group.matcher === "string" && group.matcher ? group.matcher : "All matches";
      for (const [i, hook] of group.hooks.entries()) {
        if (!record(hook) || typeof hook.type !== "string") throw new Error("Missing hook type.");
        const type = hook.type;
        const key = type === "command" ? "command" : ["agent", "prompt"].includes(type) ? "prompt" : undefined;
        const action = key ? hook[key] : undefined;
        if (key && (typeof action !== "string" || !action.trim())) throw new Error("Missing hook command or prompt.");
        const timeout = hook.timeout;
        if (timeout !== undefined && (typeof timeout !== "number" || timeout <= 0)) throw new Error("Invalid timeout.");
        handlers.set(`${event}:${g}:${i}`, { event, type, key, matcher, action: typeof action === "string" ? action : undefined,
          timeout, path: ["hooks", event, g, "hooks", i], private: secret(JSON.stringify(hook)) || secret(matcher) });
      }
    }
  }
  return { handlers, codec };
}

/** Resolve only a literal script operand, never a shell expression, search path, or account file. */
async function scriptFor(ctx: Discovery, command: string, scope: ResourceFile["scope"], pkg?: string, commandRoot?: string) {
  const match = /(?:^|\s)(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"'`;&|<>]+))(?=\s|$)/g;
  let path: string | undefined;
  for (const word of command.matchAll(match)) {
    const value = (word[1] ?? word[2] ?? word[3])!;
    if (/\.(?:[cm]?[jt]s|py|sh|bash|ps1|rb)$/i.test(value)) { path = value; break; }
  }
  if (!path) return;
  const root = pkg ?? commandRoot ?? (scope === "global" ? ctx.global : scope === "managed" ? ctx.managed : ctx.workspace);
  if (!root) return false;
  const expanded = path.replace(/^(?:~|\$HOME|\$\{HOME\})(?=[/\\])/, ctx.home)
    .replace(/^\$\{?(?:CLAUDE_PROJECT_DIR|GEMINI_PROJECT_DIR|CODEX_PROJECT_DIR)\}?(?=[/\\])/, ctx.workspace ?? "$")
    .replace(/^\$\{(?:extensionPath|CLAUDE_PLUGIN_ROOT|PLUGIN_ROOT)\}/, pkg ?? "$");
  if (/[$`\0]/.test(expanded)) return false;
  const full = resolve(root, expanded);
  const rel = relative(root, full);
  if (isAbsolute(rel) || rel.split(sep).some((part) => part === ".." || part === ".git" || part === "node_modules")) return false;
  const stat = await inspectPath(full).catch(() => undefined);
  return stat?.isFile() && stat.nlink === 1 ? full : false;
}

export async function discoverHooks(ctx: Discovery) {
  const provider = ctx.driver.id;
  const events = new Map<string, ResourceFile[]>();
  const scripts = new Map<string, { event: string; scope: ResourceFile["scope"] }>();
  const seen = new Set<string>();
  async function source(path: string, scope: ResourceFile["scope"], origin: string, pkg?: string, commandRoot?: string) {
    if (seen.has(path)) return;
    seen.add(path);
    let handlers = new Map<string, Handler>();
    const rows = await records(ctx, path, scope, origin, (text) => {
      handlers = parse(text, path, provider).handlers;
      return Array.from(handlers, ([id, hook]) => ({ id, label: `${hook.event} · ${hook.type}`,
        reason: hook.private ? "Private handler · contents hidden" : hook.matcher,
        readOnly: hook.private || !hook.key || !!pkg || !(provider === "antigravity" ? ["global", "workspace"].includes(scope) : ["global", "private"].includes(scope)) }));
    }, !pkg && (scope === "global" || scope === "private" || provider === "antigravity" && scope === "workspace") ? "edit" : undefined);
    for (const file of rows) {
      const hook = handlers.get(file.itemId!)!;
      file.group = "Automatic hooks";
      const peers = events.get(hook.event) ?? [];
      peers.push(file);
      events.set(hook.event, peers);
      if (hook.disabled) {
        file.status = "inactive";
        file.reason += " · Disabled";
      }
      if (!hook.action || hook.private) continue;
      if (!file.writable) file.details = hook.action;
      if (hook.type !== "command") continue;
      const script = await scriptFor(ctx, hook.action, scope, pkg, commandRoot);
      if (script === false) file.reason += " · Unresolved script (missing, external or linked)";
      else if (script) {
        file.reason += ` · Script: ${basename(script)}`;
        scripts.set(script, { event: hook.event, scope });
      }
    }
  }
  if (provider === "antigravity") {
    await source(join(ctx.global, "hooks.json"), "global", "Antigravity global hooks", undefined, ctx.global);
    for (const dir of ctx.dirs.slice().reverse()) {
      const directory = join(dir, ".agents");
      await source(join(directory, "hooks.json"), ctx.scope(dir),
        dir === ctx.workspace ? "Antigravity workspace hooks · trust required" : "Antigravity parent hooks · trust required",
        undefined, directory);
    }
  } else if (provider !== "omp") {
    for (const layer of ctx.layers) {
      if (!layer.exists) continue;
      const scope = layer.scope === "system" || layer.scope === "managed" ? "managed" : layer.scope === "workspace_local" ? "private"
        : layer.scope === "global" || layer.scope === "profile" ? "global" : layer.scope === "project" ? "parent" : "workspace";
      const path = layer.scope === "global" ? ctx.driver.getGlobalPrimaryPath() : layer.filePath;
      await source(path, scope, `${layer.label} · ${basename(path)}`);
    }
    if (provider === "codex") {
      await source(join(ctx.global, "hooks.json"), "global", "User hooks.json");
      for (const dir of ctx.dirs) await source(join(dir, ".codex/hooks.json"), ctx.scope(dir), "Project hooks.json · trust required");
      if (ctx.managed) for (const name of ["hooks.json", "requirements.toml"]) await source(join(ctx.managed, name), "managed", `Administrator ${name}`);
      ctx.notes.push("Codex can load both inline and standalone hooks. New or changed definitions require separate trust in Codex.");
    }
    for await (const pkg of packageDirectories(ctx)) {
      await source(join(pkg.root, "hooks/hooks.json"), pkg.scope, `${pkg.name} · package hooks`, pkg.root);
      if (provider !== "gemini") await source(pkg.manifest, pkg.scope, `${pkg.name} · manifest`, pkg.root);
    }
  }
  for (const peers of events.values()) {
    if (peers.length > 1) for (const file of peers) file.reason += ` · ${peers.length} registrations for this event`;
  }
  for (const [path, { scope, event }] of scripts) {
    const file = await ctx.add(path, scope, `${event} · referenced locally, never executed`, { label: basename(path), readOnly: true });
    if (file) file.group = "Referenced scripts";
  }
  if (provider === "claude" || provider === "omp") {
    const manual = provider === "claude";
    for (const dir of [ctx.global, ...(ctx.workspace ? [join(ctx.workspace, `.${provider}`)] : [])]) {
      for (const folder of manual ? ["workflows"] : ["hooks/pre", "hooks/post"]) {
        for (const entry of await ctx.directory(join(dir, folder))) {
          if (!entry.isFile() || !entry.name.endsWith(".js") && (manual || !entry.name.endsWith(".ts"))) continue;
          const file = await ctx.add(join(dir, folder, entry.name), dir === ctx.global ? "global" : "workspace",
            manual ? "Runs only when invoked · JavaScript source" : "Extension factory · actual event subscriptions unverified",
            { label: manual ? `/${basename(entry.name, ".js")}` : `${basename(folder)} · ${entry.name}`, readOnly: true });
          if (file) file.group = manual ? "Manual workflows" : "Hook modules";
        }
      }
    }
  }
  ctx.notes.push("These are declarations, not proof that a hook is enabled. No script is imported, run, trusted or approved here.");
}

export function hookForm(input: ResourceLocation, file: ResourceFile, text: string): FileForm {
  const { handlers, codec } = parse(text, file.filePath, input.providerId);
  const hook = handlers.get(file.itemId!);
  if (!hook || !hook.key || hook.private) throw new Error("Select a user hook without embedded credentials.");
  const key = hook.key;
  const fields = [field("action", key === "command" ? "Hook command" : "Hook prompt", hook.action,
    "Check what will run on this event. Saving does not execute it.", { required: true, multiline: true }),
  field("timeout", input.providerId === "gemini" ? "Timeout (milliseconds)" : "Timeout (seconds)", String(hook.timeout ?? ""),
    "Leave blank to use the runtime default.")];
  return { fields, render(values) {
    if (secret(values.action!) || values.action!.includes("\0")) throw new Error("Remove credentials and invalid characters before editing.");
    const timeout = values.timeout?.trim();
    if (timeout && (!/^\d+$/.test(timeout) || Number(timeout) < 1 || !Number.isSafeInteger(Number(timeout)))) throw new Error("Use a positive whole number for timeout.");
    let next = text;
    if (hook.action !== values.action) next = codec.setPath(next, [...hook.path, key], values.action);
    if ((timeout ? Number(timeout) : undefined) !== hook.timeout) {
      const path = [...hook.path, "timeout"];
      next = timeout ? codec.setPath(next, path, Number(timeout)) : codec.deletePath(next, path);
    }
    const saved = parse(next, file.filePath, input.providerId).handlers.get(file.itemId!);
    if (!saved || saved.private || saved.action !== values.action) throw new Error("Cannot update this handler safely.");
    return next;
  } };
}
