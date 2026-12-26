import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ResourceFile, ResourceLocation } from "../../shared/resources";
import { definitionFiles, definitionSources, definitionTarget } from "./definitions";
import { type Discovery, readDocument, safeSegments, stringList } from "./discovery";
import { containsCredential, field, markdownForm, splitMarkdown, type FileForm } from "./forms";
import { record } from "./records";

type Scope = ResourceFile["scope"];

async function styles(ctx: Discovery) {
  const selected = ctx.setting("outputStyle");
  const names = new Set<string>();
  for (const source of await definitionSources(ctx, "output-styles")) {
    for await (const { path, id } of definitionFiles(source.dir, ".md", false)) {
      let label = id;
      try {
        const { metadata } = splitMarkdown(await readDocument(path, true) ?? "");
        if (typeof metadata.name === "string" && metadata.name.trim() && !containsCredential(metadata.name)) label = metadata.name;
      } catch { /* The full editor reports invalid frontmatter without hiding other styles. */ }
      const shadowed = !source.plugin && names.has(label);
      if (!source.plugin) names.add(label);
      const chosen = selected === label && !shadowed;
      const state = shadowed ? "Another style with this name takes priority" : chosen ? "Selected in outputStyle" : "Available · select with /output-style";
      await ctx.add(path, source.scope, `${source.origin} · ${state}. Changes how Claude responds, not project guidance.`, {
        label, readOnly: Boolean(source.plugin), status: shadowed ? "inactive" : chosen && !source.plugin ? "included" : "conditional",
      });
    }
  }
  ctx.notes.push("Saving a style does not select it. Without “Keep coding instructions”, a custom style can replace Claude’s built-in engineering guidance.");
  await ctx.offer(definitionTarget(ctx, "output-styles"), "Output style", "brief-review", (name) => name + ".md", "Available after saving. Choose it in Claude Code with /output-style.");
}

// A runtime selector is not permission to read arbitrary files, other profiles or project guidance.
function allowedPrompt(root: string, path: string, nativeDir: string) {
  const rel = relative(root, path);
  const parts = rel.split(sep);
  if (isAbsolute(rel) || !/\.(?:md|txt|markdown)$/i.test(path) || /^(?:(?:AGENTS|GEMINI|CLAUDE)(?:\.override|\.local)?|SKILL)\.md$/i.test(basename(path))) return false;
  if (parts[0] === nativeDir) parts.shift();
  return safeSegments(parts.join("/")) && !parts.slice(0, -1).some((part) => /^(?:auth|sessions?|history|memories|memory|projects|plugins|profiles|node_modules)$/i.test(part));
}

async function codex(ctx: Discovery) {
  const sources = ctx.layers.filter((layer) => typeof layer.values?.model_instructions_file === "string").reverse();
  if (!sources.length) ctx.notes.push("No replacement configured. Set model_instructions_file in Codex settings to point to a text or Markdown file.");
  for (const [index, layer] of sources.entries()) {
    const base = dirname(layer.filePath);
    const path = resolve(base, String(layer.values!.model_instructions_file));
    const project = layer.scope === "project" || layer.scope === "workspace";
    const scope = project ? ctx.scope(dirname(base)) : layer.scope === "system" ? "managed" : "global";
    const root = project ? dirname(base) : scope === "managed" ? ctx.managed : ctx.global;
    if (!root || !allowedPrompt(root, path, ".codex")) {
      ctx.notes.push(`${layer.label}: the referenced prompt is outside the allowed text files. It was not opened.`);
      continue;
    }
    const reason = index ? "A higher-priority model_instructions_file is configured." : "Replaces the model’s base instructions. Project settings require trust.";
    const file = await ctx.add(path, scope, `${basename(layer.filePath)} · ${reason}`, { create: true, label: basename(path), status: index ? "inactive" : project ? "conditional" : "included" });
    if (file) file.group = "Model instructions";
  }
}

async function gemini(ctx: Discovery) {
  ctx.notes.push("GEMINI_SYSTEM_MD controls this full replacement. Only the host setting is known here. Session overrides and .env files are not read or changed.");
  const selector = ctx.env.GEMINI_SYSTEM_MD?.trim();
  const standard = /^(?:true|1)$/i.test(selector ?? "");
  const custom = selector && !standard && !/^(?:false|0)$/i.test(selector);
  const fallback = ctx.workspace && join(ctx.workspace, ".gemini/system.md");
  if (fallback) await ctx.add(fallback, "workspace", standard ? "Enabled on this host · replaces all built-in instructions." : "Not selected on this host. Set GEMINI_SYSTEM_MD to true in Gemini CLI to use this file.", {
    create: true, label: "Project system prompt", status: standard ? "included" : "inactive",
  });
  if (!custom) return;
  const ref = selector.replace(/^~(?=[/\\])/, ctx.home);
  if (!ctx.workspace && !isAbsolute(ref)) return;
  const path = resolve(ctx.workspace ?? ctx.global, ref);
  const scope = allowedPrompt(ctx.global, path, ".gemini") ? "global" : ctx.workspace && allowedPrompt(ctx.workspace, path, ".gemini") ? "workspace" : undefined;
  if (!scope) { ctx.notes.push("The selected path is outside approved prompt locations. No external file was opened."); return; }
  const file = ctx.files.find((f) => f.filePath === path) ?? await ctx.add(path, scope, "", { create: true });
  if (file) {
    file.reason = "Selected by GEMINI_SYSTEM_MD on this host · replaces all built-in instructions.";
    if (file.exists) file.status = "included";
  }
}

async function omp(ctx: Discovery) {
  ctx.notes.push("A project replacement wins over your profile. Within each scope, plain text wins over a template. Launch flags can override these files. Templates and imports are never evaluated here.");
  const disabled = new Set(stringList(ctx.setting("disabledProviders")));
  const nearest = await ctx.nearestOmp();
  const here = ctx.workspace && join(ctx.workspace, ".omp");
  let replacement: ResourceFile | undefined;
  for (const global of [false, true]) {
    const dirs = global ? [ctx.home] : ctx.dirs.slice().reverse();
    for (const name of ["SYSTEM.md", "SYSTEM_TEMPLATE.md"]) {
      const template = name === "SYSTEM_TEMPLATE.md";
      for (const base of dirs) {
        for (const dir of [global ? ctx.global : join(base, ".omp"), join(base, ".agent"), join(base, ".agents")]) {
          const shared = dir !== ctx.global && dir !== join(base, ".omp");
          const effect = template ? "Replaces the default template" : "Replaces the default instructions, not project context";
          const file = await ctx.add(join(dir, name), global ? "global" : ctx.scope(base), effect, {
            create: !shared, readOnly: shared, label: template ? "System template" : "System instructions",
          });
          if (!file) continue;
          file.group = "Replace the defaults";
          if (shared) file.reason += " · shared agent file";
          if (!file.exists) continue;
          let skipped: string | undefined;
          if (disabled.has(shared ? "agents" : "native")) skipped = "Discovery source disabled";
          else if (!shared && !global && nearest !== base) skipped = "A nearer .omp folder takes priority";
          else if (replacement) skipped = `${basename(replacement.filePath)} in ${replacement.scope === "global" ? "your profile" : "the project"} takes priority`;
          else {
            const prefix = await readDocument(file.filePath, true).catch(() => null);
            if (!prefix || template && !prefix.trim()) skipped = "Empty or unreadable prompt";
          }
          if (skipped) { file.status = "inactive"; file.reason += ` · ${skipped}`; }
          else replacement = file;
        }
      }
    }
  }
  const dirs = here ? [here, ctx.global] : [ctx.global];
  for (const [name, label, effect] of [
    ["APPEND_SYSTEM.md", "Additional instructions", "Adds text after the main instructions"],
    ["TITLE_SYSTEM.md", "Session titles", "Changes how automatic titles are written, not the conversation"],
  ] as const) {
    let chosen = false;
    for (const dir of dirs) {
      const file = await ctx.add(join(dir, name), dir === here ? "workspace" : "global", effect + (chosen ? " · project file takes priority" : ""), { label, create: true, status: chosen ? "inactive" : "included" });
      if (file) file.group = "Other prompts";
      if (file?.exists) chosen = true;
    }
  }
  const seen = new Set<string>();
  for (const dir of dirs) {
    for await (const { path, id } of definitionFiles(join(dir, "model-instructions"), ".md", false)) {
      const skipped = seen.has(id) || disabled.has("native");
      const file = await ctx.add(path, dir === here ? "workspace" : "global", skipped ? "A project file takes priority or native discovery is disabled." : "Adds instructions only for matching models.", {
        label: id, status: skipped ? "inactive" : "conditional",
      });
      if (file) { file.group = "Model instructions"; seen.add(id); }
    }
  }
  const templates = ctx.setting("systemPromptTemplates");
  if (record(templates)) {
    for (const [selector, value] of Object.entries(templates)) {
      if (typeof value !== "string" || containsCredential(selector)) continue;
      const ref = value.replace(/^~(?=[/\\])/, ctx.home);
      const path = isAbsolute(ref) ? resolve(ref) : ctx.workspace && resolve(ctx.workspace, ref);
      const scope = path && allowedPrompt(ctx.global, path, ".omp") ? "global" : path && ctx.workspace && allowedPrompt(ctx.workspace, path, ".omp") ? "workspace" : undefined;
      if (!path || !scope) { ctx.notes.push("A model template requires a workspace or points outside the approved folders."); continue; }
      const file = await ctx.add(path, scope, replacement ? `${basename(replacement.filePath)} takes priority.` : "Replaces the default template for this model match.", {
        label: `Template · ${selector}`, status: replacement ? "inactive" : "conditional",
      });
      if (file) file.group = "Model templates";
    }
  }
  await ctx.offer(definitionTarget(ctx, "model-instructions"), "Model instruction", "brief-review", (name) => name + ".md", "Adds text for matching models without changing the model selection.");
}

export async function discoverPrompts(ctx: Discovery) {
  switch (ctx.driver.id) {
    case "claude": return styles(ctx);
    case "codex": return codex(ctx);
    case "gemini": return gemini(ctx);
    case "omp": return omp(ctx);
  }
}

const anchors = ["append", "engineering", "skills_rules", "tools", "general", "tool_io", "specialized_tools", "exploration", "delegation", "before_editing", "verify", "cleanup", "delivery", "critical"];

export function promptForm(input: ResourceLocation, file: ResourceFile, text: string): FileForm {
  if (input.providerId === "claude") {
    const { metadata } = splitMarkdown(text);
    const keep = metadata["keep-coding-instructions"];
    return markdownForm(text, [
      field("name", "Style name", metadata.name, "Leave blank to use the file name."),
      field("description", "Description", metadata.description, "Help people choose this style."),
      field("keep-coding-instructions", "Keep coding instructions", keep === undefined ? file.exists ? "" : "Yes" : keep ? "Yes" : "No", "Choose Yes to keep Claude’s engineering guidance. Default leaves it out.", { options: ["", "Yes", "No"] }),
    ], "Style instructions", "Describe how Claude should respond.", ({ name }) => {
      if (name && /[\r\n]/.test(name)) throw new Error("Use a single line for the style name.");
    }, (key, value) => key === "keep-coding-instructions" ? value === "Yes" : value);
  }
  if (input.providerId === "omp" && basename(dirname(file.filePath)) === "model-instructions") {
    const { metadata } = splitMarkdown(text);
    if (Object.keys(metadata).some((key) => !["models", "exclude", "at"].includes(key))) throw new Error("OMP accepts only models, exclude and at in this header.");
    return markdownForm(text, [
      field("models", "Matching models", stringList(metadata.models).join("\n"), "One pattern per line, for example **/review-*.", { required: true, multiline: true }),
      field("exclude", "Except these models", stringList(metadata.exclude).join("\n"), "Optional patterns, one per line.", { multiline: true }),
      field("at", "Where to add it", metadata.at ?? "append", "Append adds text at the end. Other choices target named sections.", { options: anchors }),
    ], "Model instructions", "Added only while the model matches.", (values) => {
      if ([values.models, values.exclude].some((value) => value && value.trim().split(/\r?\n/).some((part) => !part || part !== part.trim()))) throw new Error("Use one nonempty model pattern per line with no surrounding spaces.");
    }, (key, value) => key !== "at" && value.includes("\n") ? value.split(/\r?\n/) : value);
  }
  return {
    fields: [field("body", file.label, text, "Plain text or Markdown. References and template expressions stay as written.", { required: true, multiline: true })],
    render: ({ body }) => body!.replace(/\r?\n/g, text.includes("\r\n") ? "\r\n" : "\n"),
  };
}
