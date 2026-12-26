import { join } from "node:path";
import { Discovery, inspectPath } from "./discovery";

export async function pluginManifest(root: string, provider: "codex" | "claude") {
  const candidates = provider === "codex" ? ["plugin.json", ".codex-plugin/plugin.json"] : [".claude-plugin/plugin.json"];
  for (const name of candidates) {
    const path = join(root, name);
    if ((await inspectPath(path).catch(() => undefined))?.isFile()) return path;
  }
}

// Probe only known installation layouts. Never import an extension or follow an install record's arbitrary path.
export async function* packageDirectories(ctx: Discovery) {
  const provider = ctx.driver.id;
  const seen = new Set<string>();
  async function* children(base: string, depth: number, manifest: string, scope: "global" | "workspace", name = ""): AsyncGenerator<{
    root: string; manifest: string; scope: "global" | "workspace"; name: string;
  }> {
    for (const dir of await ctx.directory(base)) {
      if (!dir.isDirectory() || dir.name.startsWith(".")) continue;
      const root = join(base, dir.name);
      if (depth > 1 || (provider === "omp" && dir.name.startsWith("@") && !name)) {
        yield* children(root, Math.max(1, depth - 1), manifest, scope, dir.name);
        continue;
      }
      if (seen.has(root)) continue;
      const path = provider === "codex" || provider === "claude" ? await pluginManifest(root, provider) : join(root, manifest);
      if (!path || provider !== "codex" && provider !== "claude" && !(await inspectPath(path).catch(() => undefined))?.isFile()) continue;
      seen.add(root);
      yield { root, manifest: path, scope, name: name && !name.startsWith("@") ? name : dir.name };
    }
  }
  if (provider === "claude" || provider === "codex") {
    yield* children(join(ctx.global, "plugins/cache"), 3, "plugin.json", "global");
    if (provider === "codex") yield* children(join(ctx.global, "plugins"), 1, "plugin.json", "global");
    if (ctx.workspace) yield* children(join(ctx.workspace, "plugins"), 1, "plugin.json", "workspace");
  } else if (provider === "gemini") {
    yield* children(join(ctx.global, "extensions"), 1, "gemini-extension.json", "global");
    if (ctx.workspace) yield* children(join(ctx.workspace, ".gemini/extensions"), 1, "gemini-extension.json", "workspace");
  } else if (provider === "omp") {
    yield* children(join(ctx.home, ".omp/plugins/node_modules"), 1, "package.json", "global");
    yield* children(join(ctx.global, "plugins"), 1, "plugin.json", "global");
    if (ctx.workspace) yield* children(join(ctx.workspace, ".omp/plugins"), 1, "plugin.json", "workspace");
  }
}
