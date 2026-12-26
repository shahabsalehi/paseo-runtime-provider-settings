import { parseTree, type Node } from "jsonc-parser/lib/esm/main.js";
import type { ResourceField, ResourceFile } from "../../shared/resources";
import { JsoncCodec } from "../codecs/jsonc";
import type { Discovery } from "./discovery";
import { readDocument } from "./discovery";
import type { FieldValues } from "./forms";

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function validId(id: string) {
  return /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(id) && !["constructor", "prototype"].includes(id);
}

export const json = new JsoncCodec("json");

// Refuse duplicate keys: parsing a last-wins object but patching its first entry can change a different definition.
export function jsonData(text: string, codec = json) {
  if (!text) return {};
  const parsed = codec.parse(text);
  if (parsed.errors.length) throw new Error("Invalid JSON. Fix the source file first.");
  function check(node: Node) {
    if (node.type === "object") {
      const keys = new Set<string>();
      for (const prop of node.children ?? []) {
        const name = prop.children![0]!.value;
        if (keys.has(name)) throw new Error("Duplicate JSON key. Fix the source file first.");
        keys.add(name);
      }
    }
    for (const child of node.children ?? []) check(child);
  }
  check(parseTree(text)!);
  return parsed.data;
}

type Entry = { id: string; label?: string; reason?: string; readOnly?: boolean; status?: ResourceFile["status"] };
type Creator = { label: string; example: string; validate?: (id: string) => boolean };

/** A record is selectable only by (approved container path, discovered ID). Never offer the container as raw text. */
export async function records(ctx: Discovery, path: string, scope: ResourceFile["scope"], origin: string,
  parse: (text: string) => Entry[], editor?: Creator | "edit") {
  const creator = editor === "edit" ? undefined : editor;
  const container = await ctx.add(path, scope, origin, { create: !!creator, readOnly: !editor });
  if (!container) return [];
  ctx.files.pop();
  let entries: Entry[];
  try { entries = container.exists ? parse(await readDocument(path) ?? "") : []; }
  catch {
    ctx.notes.push(`Cannot edit ${path}. Check the file format and duplicate IDs.`);
    return [];
  }
  const files = entries.map(({ id, label, reason, readOnly, status }): ResourceFile => ({
    ...container, itemId: id, label: label ?? id, writable: !readOnly && container.writable,
    reason: [origin, reason].filter(Boolean).join(" · "), status: status ?? "included",
  }));
  if (container.writable && creator) {
    ctx.creator = { label: creator.label, example: creator.example, directory: path };
    const name = ctx.location.newName;
    if (name) {
      if (!(creator.validate ?? validId)(name)) throw new Error(`Use a valid ${creator.label.toLowerCase()} ID, for example ${creator.example}.`);
      if (files.some((f) => f.itemId === name)) throw new Error("That ID already exists in this file. Select it to edit instead.");
      files.push({ ...container, itemId: name, label: name, exists: false, status: "new" });
    }
  }
  ctx.files.push(...files);
  return files;
}

/** Review only the public fields of one record. Private siblings and the unmasked source stay on the host. */
export function recordView(fields: ResourceField[], changes: FieldValues = {}) {
  const values = Object.fromEntries(fields.map((f) => [f.key, Object.hasOwn(changes, f.key) ? changes[f.key] : f.value]));
  return fields.filter((f) => !f.when || f.when.values.includes(values[f.when.key] ?? ""))
    .map((f) => `${f.label}: ${values[f.key] || "(not set)"}`).join("\n");
}
