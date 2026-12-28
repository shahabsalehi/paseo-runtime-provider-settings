import { basename, dirname } from "node:path";
import type { ResourceField, ResourceFile, ResourceLocation } from "../../shared/resources";
import { YamlCodec } from "../codecs/yaml";

export type FieldValues = Record<string, string>;
export interface FileForm {
  fields: ResourceField[];
  render(values: FieldValues): string;
}

export function field(key: string, label: string, value: unknown, hint: string, options: Partial<ResourceField> = {}): ResourceField {
  return { key, label, value: typeof value === "string" ? value : "", hint, ...options };
}

export function containsCredential(text: string) {
  return /(?:^|[\s"'`])(?:[\w-]*(?:api[_-]?key|password|token|secret|authorization)[\w-]*)["']?\s*[:=]\s*['"]?(?!\$|\{env:|\{file:)[^\s"']+|\bBearer\s+\S+|-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:sk-[\w-]{16,}|gh[pousr]_[\w]{20,})\b|:\/\/[^/\s:]+:[^/\s]+@/im.test(text);
}

const yaml = new YamlCodec();

export function splitMarkdown(text: string) {
  const eol: "\n" | "\r\n" = text.includes("\r\n") ? "\r\n" : "\n";
  const opening = /^\uFEFF?---[ \t]*\r?\n/.exec(text);
  if (!opening) return { metadata: {}, body: text, header: "", eol };
  const rest = text.slice(opening[0].length);
  const end = /^---[ \t]*\r?$(?:\n)?/m.exec(rest);
  if (!end) throw new Error("Close the YAML header with --- on a separate line.");
  const header = rest.slice(0, end.index);
  const { data: metadata, errors } = yaml.parse(header);
  if (errors.length) throw new Error(`Invalid YAML header at line ${errors[0]!.line + 1}.`);
  return { metadata, body: rest.slice(end.index + end[0].length), header, eol };
}

export function markdownForm(text: string, metadataFields: ResourceField[], bodyLabel: string, bodyHint: string,
  validate: (values: FieldValues) => void, convert: (key: string, value: string) => unknown = (_, value) => value) {
  const { body, header, eol } = splitMarkdown(text);
  const fields = [...metadataFields, field("body", bodyLabel, body, bodyHint, { multiline: true, required: true })];
  return {
    fields,
    render(values: FieldValues) {
      validate(values);
      let next = header;
      for (const item of metadataFields) {
        const value = values[item.key]!.trim();
        if (value === item.value && text) continue;
        if (!value) {
          if (item.value && next) next = yaml.deletePath(next, [item.key]);
          continue;
        }
        next = yaml.setPath(next, [item.key], convert(item.key, value), { eol });
      }
      const content = values.body === body ? body : values.body!.replace(/\r?\n/g, eol);
      if (header === next && text) return text.slice(0, text.length - body.length) + content;
      return (next ? `---${eol}${next}---${eol}` : "") + content;
    },
  };
}

export function skillForm(input: ResourceLocation, file: ResourceFile, text: string) {
  const { metadata } = splitMarkdown(text);
  const id = basename(file.filePath) === "SKILL.md" ? basename(dirname(file.filePath)) : basename(file.filePath, ".md");
  const portable = ["gemini", "codex", "pi", "antigravity"].includes(input.providerId);
  return markdownForm(text, [
    field("name", "Name", metadata.name ?? id, portable ? "Use a short identifier, for example review-tests." : `The file supplies the identifier ${id}.`, { required: true }),
    field("description", "When to use it", metadata.description, "Describe a task this skill can help with.", { required: true }),
  ], "Skill instructions", "Explain the steps. Scripts and reference files stay untouched.", (values) => {
    if (values.name!.length > 64 || /[\r\n<>]/.test(values.name!) || (portable && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(values.name!))) {
      throw new Error("Use a skill name of up to 64 characters. For portable skills use lowercase words joined by hyphens.");
    }
    if (values.description!.length > 1024) throw new Error("Keep the description under 1,025 characters.");
  });
}

export function renderForm(form: FileForm, changes: FieldValues) {
  const values: FieldValues = Object.create(null);
  for (const item of form.fields) {
    if (item.when && !item.when.values.includes(values[item.when.key] ?? "")) continue;
    const value = Object.hasOwn(changes, item.key) ? changes[item.key]! : item.value;
    if (item.required && !value.trim()) throw new Error(`${item.label} is required.`);
    if (item.options && !item.options.includes(value)) throw new Error(`Choose a valid value for ${item.label}.`);
    values[item.key] = value;
  }
  return form.render(values);
}
