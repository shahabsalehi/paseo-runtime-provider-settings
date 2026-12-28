import { basename, dirname, join, relative } from "node:path";
import type { ResourceFile, ResourceLocation } from "../../shared/resources";
import { TomlCodec } from "../codecs/toml";
import { definitionFiles, definitionSources, definitionTarget, noteCollision, patchFields } from "./definitions";
import { Discovery, inspectPath, readDocument } from "./discovery";
import { field, markdownForm, splitMarkdown, type FileForm } from "./forms";

const toml = new TomlCodec();
function geminiCommand(text: string) {
  const { data, errors } = toml.parse(text);
  if (errors.length || (text && typeof data.prompt !== "string")) throw new Error("Expected valid TOML with a prompt string.");
  return data;
}

export async function discoverCommands(ctx: Discovery) {
  const runtime = ctx.driver.id;
  const gemini = runtime === "gemini";
  const suffix = gemini ? ".toml" : ".md";
  const sources = await definitionSources(ctx, "commands");
  const seen = new Map<string, ResourceFile>();
  const skills = new Set<string>();
  if (runtime === "claude") {
    for (const source of sources) {
      if (source.plugin) continue;
      const dir = join(dirname(source.dir), "skills");
      for (const entry of await ctx.directory(dir)) {
        if (entry.isDirectory() && (await inspectPath(join(dir, entry.name, "SKILL.md")).catch(() => undefined))?.isFile()) skills.add(entry.name);
      }
    }
  }
  if (runtime === "omp" && ctx.workspace) {
    for (const id of ["Claude", "Opencode"]) {
      if (ctx.setting("commands", `enable${id}Project`) !== false) sources.push({
        dir: join(ctx.workspace, `.${id.toLowerCase()}`, "commands"), scope: "workspace", origin: `Compatible ${id} command`, plugin: id,
      });
    }
  }
  for (const source of sources) {
    const directories = runtime === "opencode" ? [source.dir, join(dirname(source.dir), "command")] : [source.dir];
    for (const dir of directories) {
      const nested = runtime !== "omp" && runtime !== "pi" || source.plugin === "Claude";
      for await (const { id, path } of definitionFiles(dir, suffix, nested)) {
        const name = runtime === "opencode" ? id : id.replaceAll("/", ":");
        const label = source.plugin && runtime === "claude" ? `/${source.plugin}:${name}` : `/${name}`;
        const entry = await ctx.add(path, source.scope, `${source.origin} · ${relative(dirname(dir), path)}`, {
          label, readOnly: !!source.plugin || dir !== source.dir, status: source.plugin ? "conditional" : "included",
        });
        if (!entry) continue;
        try {
          const sourceText = await readDocument(path, !gemini) ?? "";
          if (gemini) geminiCommand(sourceText);
          else splitMarkdown(sourceText);
        } catch {
          entry.writable = false;
          entry.status = "inactive";
          entry.reason += gemini ? " · Invalid TOML or missing prompt. Fix at source." : " · Invalid YAML header. Fix at source.";
          continue;
        }
        if (runtime === "opencode" && (ctx.setting("commands", name) !== undefined || ctx.setting("command", name) !== undefined)) {
          entry.reason += ` · Also defined inline as ${name}. Later sources replace earlier ones.`;
        }
        if (skills.has(name)) {
          entry.status = "inactive";
          entry.reason += " · A skill takes priority over this command.";
        }
        if (runtime === "omp" && source.plugin === "Claude" && name.includes(":")) entry.reason += ` · Also /${basename(id)}`;
        if (source.plugin) {
          if (seen.has(label)) entry.reason += " · Name also used by a native command";
        } else noteCollision(seen, entry);
      }
    }
  }
  ctx.notes.push("Arguments, file references and shell fragments are saved as text. Your runtime can expand them when you use a command.");
  await ctx.offer(definitionTarget(ctx, "commands"), "Command", runtime === "omp" ? "review" : "team/review", (name) => name + suffix,
    "Save a reusable prompt. Nothing runs in this editor.");
}

export function commandForm(input: ResourceLocation, text: string): FileForm {
  const runtime = input.providerId;
  if (runtime === "gemini") {
    const data = geminiCommand(text);
    const fields = [
      field("description", "Description", data.description, "A short summary for the command list."),
      field("prompt", "Prompt template", data.prompt, "Use {{args}} for input. Gemini can read @{files} and run !{commands} on invocation.", { required: true, multiline: true }),
    ];
    return { fields, render: (values) => patchFields(toml, text, data, values, ["description", "prompt"]) };
  }
  const { metadata } = splitMarkdown(text);
  const fields = [field("description", "Description", metadata.description, "What the command does.")];
  if (runtime === "opencode") {
    fields.push(field("agent", "Agent", metadata.agent, "Optional agent ID."), field("model", "Model", metadata.model, "Optional provider/model or provider/model#variant."));
  } else {
    const hint = Object.hasOwn(metadata, "argumentHint") ? "argumentHint" : "argument-hint";
    fields.push(field(hint, "Argument hint", metadata[hint], "For example: [file] [focus]."));
  }
  return markdownForm(text, fields, "Prompt template", "Use $ARGUMENTS for the supplied text. Shell fragments are not executed here.", (values) => {
    if (values.model && !/^[^\s/#]+\/[^\s#]+(?:#[^\s#]+)?$/.test(values.model)) throw new Error("Use provider/model or provider/model#variant.");
  });
}
