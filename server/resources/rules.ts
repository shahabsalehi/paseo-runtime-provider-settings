import { basename, dirname, join, posix, relative, sep } from "node:path";
import type { ResourceFile, ResourceLocation } from "../../shared/resources";
import { definitionFiles, definitionSources, definitionTarget, noteCollision } from "./definitions";
import { Discovery, readDocument } from "./discovery";
import { field, markdownForm, splitMarkdown, type FileForm } from "./forms";

// A path preview is a string comparison. No stat, import expansion, regex trigger or rule execution.
function patterns(value: unknown): string[] {
  if (value === undefined) return [];
  const list = typeof value === "string" ? value.split(/,(?![^{}]*\})/) : value;
  if (!Array.isArray(list) || !list.length || list.length > 1000) throw new Error("Use one file pattern per line.");
  let budget = 1000;
  return list.map((item) => {
    if (typeof item !== "string" || !item.trim() || item.length > 512) throw new Error("File patterns must be non-empty text.");
    const pattern = item.trim();
    let total = 1;
    const plain = pattern.replace(/\\./g, "").replace(/\[[^\]]+\]/g, "").replace(/\{([^{}]+)\}/g, (_, group: string) => {
      if (group.includes("..")) throw new Error("Use explicit alternatives, for example *.{ts,tsx}.");
      total *= group.split(",").length;
      return "";
    });
    budget -= total;
    if (/[\[\]{}]|[?*+@!]\(/.test(plain) || budget < 0 || /^!/.test(pattern)) {
      throw new Error("Check brackets and braces. Use simple glob patterns like src/**/*.ts.");
    }
    return pattern;
  });
}

function pathResult(globs: string[], example?: string) {
  if (!globs.length) return "";
  if (!example) return `File patterns: ${globs.join(", ")}`;
  const matches = globs.some((glob) => posix.matchesGlob(glob.includes("/") ? example : posix.basename(example), glob.replace(/^\//, "")));
  return `${matches ? "Matches" : "Does not match"} ${example}`;
}

function triggers(meta: Record<string, unknown>) {
  return ["condition", "ttsr_trigger", "astCondition", "ast-condition", "question"].some((key) => Object.hasOwn(meta, key));
}

function classify(file: ResourceFile, meta: Record<string, unknown>, omp: boolean, sticky: boolean, example?: string, antigravity = false) {
  const globs = patterns(omp || antigravity ? meta.globs ?? (antigravity ? meta.glob : undefined) : meta.paths);
  const match = pathResult(globs, example);
  if (antigravity) {
    const trigger = meta.trigger;
    if (!["always_on", "model_decision", "glob", "manual"].includes(String(trigger))) throw new Error("Invalid Antigravity rule trigger.");
    if (trigger === "glob") {
      if (!globs.length) throw new Error("Antigravity glob rules need file patterns.");
      file.status = "conditional";
      file.reason += ` · ${match}. Activates on matching files.`;
    } else if (trigger === "always_on") {
      file.status = "included";
      file.reason += " · Always included, regardless of path.";
    } else if (trigger === "model_decision") {
      if (typeof meta.description !== "string" || !meta.description.trim()) throw new Error("Antigravity model_decision rules need a description.");
      file.status = "conditional";
      file.reason += " · The agent decides whether the description matches the task.";
    } else {
      file.status = "conditional";
      file.reason += " · Manual rule; Antigravity CLI does not support @-mentioning manual rules.";
    }
    return;
  }
  if (!omp) {
    file.status = globs.length ? "conditional" : "included";
    file.reason += globs.length ? ` · ${match}. Loads on matching file access.` : " · All files at session start.";
    return;
  }
  if (Object.hasOwn(meta, "alwaysApply") && typeof meta.alwaysApply !== "boolean") throw new Error("Invalid alwaysApply.");
  for (const key of ["condition", "ttsr_trigger", "agents"]) {
    if (meta[key] !== undefined) triggerList(meta[key]);
  }
  if (triggers(meta)) {
    file.status = "conditional";
    file.reason += ` · ${match ? match + ". " : ""}Requires a runtime trigger; the path alone is not enough.`;
  } else if (sticky || meta.alwaysApply) {
    file.reason += sticky ? " · Sticky guidance at session start." : " · Always included, regardless of path.";
  } else if (typeof meta.description === "string" && meta.description.trim()) {
    file.status = "conditional";
    file.reason += ` · ${match ? match + ". " : ""}Rulebook suggestion only. The agent chooses whether to read it.`;
  } else {
    file.status = "inactive";
    file.reason += " · Add a description, an automatic trigger or always-on guidance.";
  }
  if (meta.agents !== undefined) {
    if (file.status !== "inactive") file.status = "conditional";
    file.reason += " Also depends on the active agent.";
  }
}

export async function discoverRules(ctx: Discovery) {
  const omp = ctx.driver.id === "omp";
  const sample = ctx.location.examplePath?.trim().replaceAll("\\", "/");
  if (sample && (/^(?:\/|\w:)/.test(sample) || sample.split("/").some((part) => !part || part === ".."))) {
    throw new Error("Enter a relative example such as src/app.ts.");
  }
  const seen = new Map<string, ResourceFile>();
  const sources = await definitionSources(ctx, "rules");
  if (omp && ctx.workspace) {
    const localDir = join(ctx.workspace, ".omp/rules");
    if (!sources.some((s) => s.dir === localDir)) sources.unshift({ dir: localDir, scope: "workspace", origin: "This project" });
  }
  for (const source of sources) {
    if (omp && source.scope === "parent") continue;
    if (!omp && source.plugin) continue;
    let example = sample;
    if (example && ctx.workspace && source.scope === "parent") {
      const base = dirname(dirname(source.dir));
      example = relative(base, join(ctx.workspace, example)).split(sep).join("/");
    }
    for (const suffix of omp ? [".md", ".mdc"] : [".md"]) {
      for await (const { id, path } of definitionFiles(source.dir, suffix, ctx.driver.id === "claude")) {
        const entry = await ctx.add(path, source.scope, source.origin, { label: id, readOnly: !!source.plugin });
        if (entry) await check(entry, false, example);
      }
    }
  }
  async function check(entry: ResourceFile, sticky: boolean, example?: string) {
    try {
      const meta = splitMarkdown(await readDocument(entry.filePath, true) ?? "").metadata;
      classify(entry, meta, omp, sticky, example, ctx.driver.id === "antigravity");
      if (omp) noteCollision(seen, entry);
    } catch {
      entry.status = "inactive";
      entry.writable = false;
      entry.reason += " · Invalid or unsupported condition. Check the original file; the runtime may ignore the restriction.";
    }
  }
  if (omp) {
    const nearest = await ctx.nearestOmp();
    for (const dir of [ctx.global, nearest, ctx.workspace]) {
      if (!dir) continue;
      const user = dir === ctx.global;
      const file = await ctx.add(join(dir, user ? "" : ".omp", "RULES.md"), ctx.scope(dir), "Sticky rules", { create: true, label: user ? "RULES.md" : ".omp/RULES.md" });
      if (file?.exists) await check(file, true, sample);
    }
  }
  ctx.notes.push("This example is not opened. Rules guide the agent; they do not grant permissions.");
  await ctx.offer(definitionTarget(ctx, "rules"), "Rule", "testing", (name) => name + ".md", "Guidance for a particular kind of work.");
}

function triggerList(value: unknown) {
  const values = Array.isArray(value) ? value : [value];
  if (!values.length || values.some((v) => typeof v !== "string" || !v.trim())) throw new Error("Use one condition per line.");
  return values.join("\n");
}

export function ruleForm(input: ResourceLocation, file: ResourceFile, text: string): FileForm {
  const omp = input.providerId === "omp";
  const antigravity = input.providerId === "antigravity";
  const { metadata } = splitMarkdown(text);
  const sticky = omp && basename(file.filePath) === "RULES.md" && basename(dirname(file.filePath)) !== "rules";
  const key = omp || antigravity ? Object.hasOwn(metadata, "glob") && !Object.hasOwn(metadata, "globs") ? "glob" : "globs" : "paths";
  const fields = [];
  if (!sticky) {
    if (antigravity) {
      fields.push(field("trigger", "Activation", metadata.trigger ?? "model_decision", "Choose when Antigravity loads this rule.", {
        options: ["model_decision", "always_on", "glob", "manual"],
      }));
      fields.push(field("description", "Description", metadata.description, "Required for model_decision rules; recommended for all rules."));
    } else if (omp) {
      fields.push(field("description", "Rulebook description", metadata.description, "When should the agent look up this rule?"));
      fields.push(field("alwaysApply", "Always include", metadata.alwaysApply === true || !text ? "Yes" : "No",
        "Runtime triggers, if present, still take priority.", { options: ["Yes", "No"] }));
      const condition = Object.hasOwn(metadata, "ttsr_trigger") ? "ttsr_trigger" : "condition";
      fields.push(field(condition, "Runtime triggers", metadata[condition] === undefined ? "" : triggerList(metadata[condition]),
        "Optional OMP conditions, one per line. Only OMP evaluates these.", { multiline: true }));
      fields.push(field("agents", "Agent filters", metadata.agents === undefined ? "" : triggerList(metadata.agents),
        "Optional agent patterns, one per line.", { multiline: true }));
    }
    fields.push(field(key, "File patterns", patterns(metadata[key]).join("\n"),
      omp ? "One glob per line. Advisory for rulebook entries; limits triggered rules." : "One per line, e.g. src/**/*.ts. Leave blank for all files.", { multiline: true }));
  }
  return markdownForm(text, fields, "Rule instructions", "What should the agent do?", (values) => {
    if (omp && !sticky && !values.condition?.trim() && !values.ttsr_trigger?.trim() && !metadata.question &&
      !metadata.astCondition && !metadata["ast-condition"] && values.alwaysApply !== "Yes" && !values.description?.trim()) {
      throw new Error("Add a rulebook description or choose Always include.");
    }
    if (antigravity) {
      if (!["model_decision", "always_on", "glob", "manual"].includes(values.trigger!)) throw new Error("Choose a valid activation mode.");
      if (values.trigger === "glob" && !patterns(values[key]!.split(/\r?\n/)).length) throw new Error("Add at least one file pattern for a glob rule.");
      if (values.trigger === "model_decision" && !values.description?.trim()) throw new Error("Add a description for a model_decision rule.");
    }
  }, (name, value) => {
    if (name === key) {
      const items = patterns(value.split(/\r?\n/));
      return antigravity ? items.join(", ") : items;
    }
    if (name === "alwaysApply") return value === "Yes";
    if (name === "description" || name === "trigger") return value;
    return triggerList(value.split(/\r?\n/)).split("\n");
  });
}
