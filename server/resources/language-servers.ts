import { join } from "node:path";
import type { ResourceFile } from "../../shared/resources";
import { YamlCodec } from "../codecs/yaml";
import { readOwnConfigPath } from "../provenance";
import type { Discovery } from "./discovery";
import { containsCredential, field, type FileForm } from "./forms";
import { json, jsonData, record, records, validId } from "./records";

const yaml = new YamlCodec();
const filenames = [".lsp.yml", "lsp.yml", ".lsp.yaml", "lsp.yaml", ".lsp.json", "lsp.json"];
const supported = ["command", "args", "fileTypes", "rootMarkers", "languageId", "disabled", "settings", "initOptions", "initializationOptions", "capabilities"];
const validServer = (name: string) => validId(name) && name !== "servers" && name !== "idleTimeoutMs";

function parse(text: string, path: string) {
  const codec = path.endsWith(".json") ? json : yaml;
  const { data, errors } = codec === json ? { data: jsonData(text), errors: [] } : yaml.parse(text);
  if (errors.length || (data.servers !== undefined && !record(data.servers))) throw new Error("Check the language server mapping.");
  const wrapped = !!data.servers || !text;
  return { codec, wrapped, servers: wrapped ? (data.servers ?? {}) as Record<string, unknown> : data };
}

function secret(value: unknown) {
  const text = JSON.stringify(value);
  return containsCredential(text) || /"(?:headers|env|auth|credentials|privateKey)"\s*:|--(?:token|secret|password|api[-_]?key)\b/i.test(text);
}

type Layer = { file: ResourceFile; source: string; data: Record<string, unknown> };

// OMP merges one level per name. Assignment replaces an entire settings object, never its individual members.
function explain(layers: Layer[]) {
  const winners = new Map<string, Layer>();
  for (const layer of layers) {
    for (const key of Object.keys(layer.data)) winners.set(key, layer);
  }
  const full = winners.has("command") && (winners.has("extensionToLanguage") || (winners.has("fileTypes") && winners.has("rootMarkers")));
  const details = Array.from(winners, ([key, layer]) => {
    const value = layer.data[key];
    const visible = supported.includes(key) && !secret(value);
    const preview = visible ? JSON.stringify(value) : "hidden";
    return `${key}: ${preview.length > 200 ? preview.slice(0, 197) + "…" : preview} · ${layer.source}`;
  });
  for (const { file, data } of layers) {
    const active: string[] = [], replaced: string[] = [];
    for (const key of Object.keys(data)) (winners.get(key)?.file === file ? active : replaced).push(key);
    if (active.length) file.reason += ` · Supplies ${active.join(", ")}`;
    if (replaced.length) file.reason += ` · Overridden: ${replaced.join(", ")}`;
    if (!active.length && replaced.length) file.status = "inactive";
    file.details = [full ? "Combined file settings" : "Partial definition · needs built-in or plugin defaults", ...details].join("\n");
  }
}

export async function discoverLanguageServers(ctx: Discovery) {
  const groups = new Map<string, Layer[]>();
  const workspace = ctx.workspace;
  const project = readOwnConfigPath(ctx.userSettings, ["lsp", "projectConfig"]) !== false;
  const roots = [
    { dir: ctx.home, label: "Home", global: true, writable: false },
    { dir: ctx.global, label: "Profile", global: true, writable: !workspace },
  ];
  if (workspace && project) roots.push({ dir: join(workspace, ".omp"), label: ".omp", global: false, writable: true },
    { dir: workspace, label: "Project root", global: false, writable: true });
  if (workspace && !project) ctx.notes.push("This profile disables project LSP files. Workspace settings cannot turn them back on.");
  ctx.notes.push("Root files override .omp, then profile and home files. Each settings object replaces the previous one. Built-ins and session plugins may add defaults. Server availability is not checked.");
  for (const root of roots) {
    const target = root.writable && root.dir !== workspace;
    for (const name of filenames) {
      const path = join(root.dir, name);
      const source = `${root.label}/${name}`;
      let map: Record<string, unknown> = {};
      const files = await records(ctx, path, root.global ? "global" : "workspace", source, (text) => {
        map = parse(text, path).servers;
        return Object.entries(map).filter(([id]) => id !== "idleTimeoutMs").map(([id, data]) => ({
          id, label: `${id} · ${source}`, readOnly: !root.writable || !validServer(id) || !record(data),
          reason: record(data) ? undefined : "Invalid server. Expected an object.",
        }));
      }, target && name === "lsp.json" ? { label: "Language server", example: "my-language", validate: validServer }
        : root.writable ? "edit" : undefined);
      for (const file of files) {
        const id = file.itemId!;
        const data = map[id];
        if (!file.exists || !record(data)) continue;
        const group = groups.get(id) ?? [];
        group.push({ file, data, source });
        groups.set(id, group);
      }
    }
  }
  for (const layers of groups.values()) explain(layers);
  ctx.files.reverse();
}

export function languageServerForm(file: ResourceFile, text: string): FileForm {
  const { codec, wrapped, servers } = parse(text, file.filePath);
  const id = file.itemId!;
  const item = Object.hasOwn(servers, id) ? servers[id] : {};
  if (!record(item)) throw new Error("Expected a language server object.");
  const path = wrapped ? ["servers", id] : [id];
  const init = Object.hasOwn(item, "initializationOptions") && !Object.hasOwn(item, "initOptions") ? "initializationOptions" : "initOptions";
  const lists = ["args", "fileTypes", "rootMarkers"];
  const objects = ["settings", "capabilities", init];
  const fields: FileForm["fields"] = [];
  for (const [key, label, hint] of [
    ["command", "Command", "Name or path of the server program. This editor does not run it."],
    ["args", "Arguments", "One per line. Spaces inside a line stay together."],
    ["fileTypes", "File types", "One extension or filename per line, such as .ts or Dockerfile."],
    ["rootMarkers", "Project markers", "One per line, such as package.json. OMP checks these at runtime."],
    ["languageId", "Language ID", "Optional language identifier for opened files."],
    ["disabled", "Server state", "Default uses the lower layer or built-in setting."],
    ["settings", "Settings (JSON)", "A complete object, not a patch. Clear to inherit from the next source."],
    [init, "Initialization options (JSON)", "Options passed at startup. Replaces the previous object."],
    ["capabilities", "Capabilities (JSON)", "Server features. Replaces the previous object."],
  ] as const) {
    const value = item[key];
    if (value !== undefined && secret(value)) throw new Error("Private values detected. Manage this server in the source file.");
    const list = lists.includes(key), object = objects.includes(key);
    if (value !== undefined && (list ? !Array.isArray(value) || !value.every((s) => typeof s === "string" && !/[\r\n]/.test(s))
      : object ? !record(value) : typeof value !== (key === "disabled" ? "boolean" : "string"))) throw new Error(`Check the ${key} field in this file.`);
    const display = value === undefined ? "" : key === "disabled" ? value ? "Disabled" : "Enabled" :
      list ? (value as string[]).join("\n") : object ? JSON.stringify(value, null, 2) : value;
    fields.push(field(key, label, display, hint, { required: !file.exists && ["command", "fileTypes", "rootMarkers"].includes(key),
      multiline: list || object, options: key === "disabled" ? ["", "Enabled", "Disabled"] : undefined }));
  }
  return { fields, render(values) {
    let next = text;
    for (const { key, value } of fields) {
      const raw = values[key]!;
      if (raw === value) continue;
      const updated = !raw.trim() ? undefined : objects.includes(key) ? jsonData(raw) : lists.includes(key) ? raw.split(/\r?\n/) : key === "disabled" ? raw === "Disabled" : raw.trim();
      if (updated !== undefined && secret(updated)) throw new Error("Keep credentials outside language server definitions.");
      next = updated === undefined ? codec.deletePath(next, [...path, key]) : codec.setPath(next, [...path, key], updated);
    }
    parse(next, file.filePath);
    return next;
  } };
}
