import { basename, join, relative } from "node:path";
import type { ResourceFile, ResourceLocation } from "../../shared/resources";
import { TomlCodec } from "../codecs/toml";
import type { DiscoveredMarkdownAgent } from "../drivers/types";
import { projectDirectories } from "../drivers/workspace-files";
import { readOwnConfigPath } from "../provenance";
import { definitionFiles, definitionSources, definitionTarget, noteCollision, patchFields } from "./definitions";
import { Discovery, readDocument } from "./discovery";
import { field, markdownForm, splitMarkdown, type FileForm } from "./forms";

const toml = new TomlCodec();
const required = ["name", "description", "developer_instructions"];

function codexAgent(text: string) {
  const { data, errors } = toml.parse(text);
  if (errors.length) throw new Error("Invalid TOML.");
  if (text && required.some((key) => typeof data[key] !== "string" || !data[key].trim())) {
    throw new Error("Codex requires a name, description and developer instructions.");
  }
  return data;
}

function nameOf(id: string, meta: Record<string, unknown>) {
  const name = meta.name ?? id;
  if (typeof name !== "string" || !name.trim() || /[\r\n\0]/.test(name)) throw new Error("Invalid agent name.");
  return name;
}

export async function openCodeAgents(global: string, workspace?: string | null, root?: string | null) {
  const agents: DiscoveredMarkdownAgent[] = [];
  const dirs = workspace ? projectDirectories(workspace, root ?? workspace) : [];
  for (const dir of [global, ...dirs.map((dir) => join(dir, ".opencode"))]) {
    for await (const { path, id } of definitionFiles(join(dir, "agents"), ".md", true)) {
      try {
        const { metadata } = splitMarkdown(await readDocument(path, true) ?? "");
        if (metadata.disabled !== true) agents.push({ name: nameOf(id, metadata), scope: dir === global ? "global" : "workspace", filePath: path });
      } catch { /* An invalid file is reported by the file editor, not offered as a runnable agent. */ }
    }
  }
  return agents;
}

export async function discoverAgents(ctx: Discovery) {
  const runtime = ctx.driver.id;
  const suffix = runtime === "codex" ? ".toml" : ".md";
  const seen = new Map<string, ResourceFile>();
  for (const source of await definitionSources(ctx, "agents")) {
    for await (const { path, id } of definitionFiles(source.dir, suffix,
      runtime === "opencode" || runtime === "claude" || runtime === "antigravity")) {
      const entry = await ctx.add(path, source.scope, `${source.origin} · ${relative(source.dir, path)}`,
        { label: id, readOnly: !!source.plugin, status: source.plugin ? "conditional" : "included" });
      if (!entry) continue;
      try {
        const text = await readDocument(path, runtime !== "codex") ?? "";
        if (runtime === "gemini" && /^\s*(?:-\s+)?kind:\s*["']?remote\b/m.test(text.split(/\r?\n---/)[0]!)) {
          entry.reason += " · Remote agent, not connected";
          entry.status = "conditional";
          entry.writable = false;
          continue;
        }
        const meta = runtime === "codex" ? codexAgent(text) : splitMarkdown(text).metadata;
        if (runtime === "gemini" && meta.kind === "remote") {
          entry.reason += " · Remote agent, not connected";
          entry.status = "conditional";
          entry.writable = false;
        }
        if (runtime !== "opencode" && runtime !== "codex" && entry.writable &&
            (!text || typeof meta.name !== "string" || typeof meta.description !== "string")) {
          throw new Error("Missing required agent metadata.");
        }
        entry.label = nameOf(id, meta);
        if (source.plugin && runtime === "claude") entry.label = `${source.plugin}:${entry.label}`;
        if (runtime === "opencode") {
          if (ctx.setting("agents", entry.label) !== undefined) entry.reason += ` · Merges with agents.${entry.label} in configuration`;
          if (meta.disabled === true || ctx.setting("agents", entry.label, "disabled") === true) {
            entry.status = "inactive";
            entry.reason += " · Disabled";
          }
        }
        noteCollision(seen, entry, runtime === "opencode");
      } catch {
        entry.status = "inactive";
        entry.writable = false;
        entry.reason += ` · Invalid ${runtime === "codex" ? "TOML" : "YAML header"} or missing required fields. Fix at source.`;
      }
    }
  }
  if (runtime === "codex") ctx.notes.push("Agents inherit approval policy, sandbox, providers and MCP servers from the parent session.");
  await ctx.offer(definitionTarget(ctx, "agents"), "Agent", "code-reviewer", (name) => name + suffix,
    "Give the agent one responsibility. Creating a file does not run the agent.");
}

export function agentForm(input: ResourceLocation, file: ResourceFile, text: string): FileForm {
  const runtime = input.providerId;
  const oc = runtime === "opencode";
  const meta = runtime === "codex" ? codexAgent(text) : splitMarkdown(text).metadata;
  const fields = [
    field("name", "Name", meta.name ?? (text ? "" : basename(file.filePath).replace(/\.(md|toml)$/, "")),
      oc ? "Leave blank to use the file path. Matching inline settings are merged." : "The identifier the parent agent uses.", { required: !oc }),
    field("description", "When to delegate", meta.description, "Describe which task to hand off.", { required: !oc }),
  ];
  if (typeof meta.model !== "object" || Array.isArray(meta.model)) {
    fields.push(field("model", "Model", Array.isArray(meta.model) ? meta.model.join(", ") : meta.model,
      oc ? "Optional provider/model, with an optional #variant." : runtime === "omp" ? "A model or role, such as @review." : "Optional. Leave empty for the runtime default."));
  }
  if (runtime === "codex") {
    for (const [feature, label] of [["shell_tool", "Shell access"], ["plugins", "Plugins"], ["request_permissions_tool", "Permission requests"]]) {
      const key = `features.${feature}`;
      fields.push(field(key, label, readOwnConfigPath(meta, key.split(".")) === false ? "Disabled" : "", "Can restrict but never expand parent access.", { options: ["", "Disabled"] }));
    }
    fields.push(field("developer_instructions", "Agent instructions", meta.developer_instructions, "The role and limits for this agent.", { multiline: true, required: true }));
    return { fields, render(values) {
      if (!/^[\w-]+$/.test(values.name!)) throw new Error("Use letters, numbers, underscores or hyphens for the agent name.");
      const keys = fields.filter((f) => !text || f.value !== values[f.key]).map((f) => f.key);
      const next = patchFields(toml, text, meta, values, keys, (key, value) => key.startsWith("features.") ? false : value);
      codexAgent(next);
      return next;
    } };
  }
  if (oc) {
    fields.push(field("mode", "Available as", meta.mode ?? (text ? "" : "subagent"), "Primary runs directly; subagent receives delegated work.", { options: ["", "primary", "subagent", "all"] }));
    if (Array.isArray(meta.permissions)) fields.push(field("permissions", "Permission rules", JSON.stringify(meta.permissions, null, 2),
      "Ordered JSON rules: action, resource and effect (allow, ask or deny).", { multiline: true }));
  } else {
    const tools = Array.isArray(meta.tools) ? meta.tools.join(", ") || "[]" : meta.tools;
    fields.push(field("tools", "Allowed tools", tools, "Comma-separated tool names. Empty uses the runtime default; [] selects none."));
  }
  return markdownForm(text, fields, "Agent instructions", "Explain what to do and when to stop.", (values) => {
    if (runtime === "gemini" && !/^[a-z0-9_-]+$/.test(values.name!)) throw new Error("Use lowercase letters, numbers, hyphens and underscores.");
    if (oc && values.model && !/^[^\s/#]+\/[^\s#]+(?:#[^\s#]+)?$/.test(values.model)) throw new Error("Use provider/model or provider/model#variant.");
  }, (key, value) => {
    if (key === "tools" || (key === "model" && Array.isArray(meta.model))) {
      if (value === "[]") return [];
      const items = value.split(",").map((item) => item.trim());
      if (items.some((item) => !item)) throw new Error("Remove empty entries between commas.");
      return items;
    }
    if (key === "permissions") {
      let rules;
      try { rules = JSON.parse(value); } catch { throw new Error("Enter a JSON array of permission rules."); }
      if (!Array.isArray(rules) || !rules.every((rule) => typeof rule?.action === "string" && typeof rule.resource === "string" &&
        ["allow", "ask", "deny"].includes(rule.effect))) throw new Error("Each permission needs an action, resource and effect.");
      return rules;
    }
    return value;
  });
}
