import { readdir } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import type { ResourceFile } from "../../shared/resources";
import type { FormatCodec } from "../codecs/types";
import { readOwnConfigPath } from "../provenance";
import { Discovery, inspectPath } from "./discovery";
import type { FieldValues } from "./forms";
import { packageDirectories } from "./packages";

export async function* definitionFiles(root: string, suffix: string, nested: boolean, dir = root): AsyncGenerator<{ path: string; id: string }> {
  if (!(await inspectPath(dir).catch(() => undefined))?.isDirectory()) return;
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory() && nested) yield* definitionFiles(root, suffix, true, path);
    if (entry.isFile() && entry.name.endsWith(suffix)) {
      yield { path, id: relative(root, path).slice(0, -suffix.length).split(sep).join("/") };
    }
  }
}

type DefinitionSource = { dir: string; scope: ResourceFile["scope"]; origin: string; plugin?: string };

export async function definitionSources(ctx: Discovery, folder: string) {
  const runtime = ctx.driver.id;
  const nativeDir = runtime === "antigravity" ? ".agents" : `.${runtime}`;
  const nativeFolder = runtime === "pi" && folder === "commands" ? "prompts" : folder;
  const sources: DefinitionSource[] = [];
  if (runtime === "claude" && ctx.managed) {
    sources.push({ dir: join(ctx.managed, ".claude", folder), scope: "managed", origin: "Organization" });
  }
  const project = runtime === "omp" ? [folder === "commands" ? ctx.workspace : await ctx.nearestOmp()]
    : runtime === "gemini" ? [ctx.workspace] : ctx.dirs.slice().reverse();
  for (const dir of project) {
    if (!dir) continue;
    sources.push({ dir: join(dir, nativeDir, nativeFolder), scope: ctx.scope(dir), origin: dir === ctx.workspace ? "This project" : "Inherited project" });
  }
  sources.push({ dir: join(ctx.global, nativeFolder), scope: "global", origin: runtime === "omp" ? "Active OMP profile" : "Your defaults" });
  for await (const pkg of packageDirectories(ctx)) {
    sources.push({ dir: join(pkg.root, nativeFolder), scope: pkg.scope, origin: `Package: ${pkg.name}`, plugin: pkg.name });
  }
  return sources;
}

export function definitionTarget(ctx: Discovery, folder: string) {
  const nativeDir = ctx.driver.id === "antigravity" ? ".agents" : `.${ctx.driver.id}`;
  const nativeFolder = ctx.driver.id === "pi" && folder === "commands" ? "prompts" : folder;
  return join(ctx.workspace ? join(ctx.workspace, nativeDir) : ctx.global, nativeFolder);
}

export function noteCollision(seen: Map<string, ResourceFile>, file: ResourceFile, merge = false) {
  if (file.status !== "included") return;
  const first = seen.get(file.label);
  if (!first) { seen.set(file.label, file); return; }
  const which = `${basename(first.filePath)} in ${first.scope === "global" ? "your defaults" : first.scope === "workspace" ? "this project" : first.scope}`;
  if (merge) file.reason += ` · Merges with ${which}`;
  else {
    file.status = "inactive";
    file.reason += ` · ${which} takes priority`;
  }
  first.reason += " · Another source uses this name";
}

/** Patch only the named keys. Dotted keys address known nested fields, never client-supplied paths. */
export function patchFields(codec: FormatCodec, text: string, data: Record<string, unknown>, values: FieldValues,
  keys: string[], convert: (key: string, value: string) => unknown = (_, value) => value) {
  let next = text;
  for (const key of keys) {
    const path = key.split(".");
    const value = values[key];
    if (value === undefined) continue;
    const old = readOwnConfigPath(data, path);
    const updated = value === "" ? undefined : convert(key, value);
    if (old === updated) continue;
    next = updated === undefined ? codec.deletePath(next, path) : codec.setPath(next, path, updated);
  }
  if (codec.parse(next).errors.length) throw new Error("This change does not produce a valid file.");
  return next;
}
