import { basename, dirname, join, relative } from "node:path";
import type { ResourceFile } from "../../shared/resources";
import { Discovery, readDocument, stringList } from "./discovery";
import { splitMarkdown } from "./forms";
import { packageDirectories } from "./packages";

type Scope = ResourceFile["scope"];

export async function discoverSkills(ctx: Discovery) {
  const runtime = ctx.driver.id;
  const user = runtime === "codex" ? join(ctx.home, ".agents") : ctx.global;
  const nativeDir = runtime === "codex" || runtime === "antigravity" ? ".agents" : `.${runtime}`;
  const sources: { dir: string; scope: Scope; origin: string; readOnly: boolean; plugin?: string; disabled?: boolean }[] = [];
  const add = (root: string, scope: Scope, origin: string, readOnly = true, disabled = false) => {
    sources.push({ dir: join(root, "skills"), scope, origin, readOnly, disabled });
  };
  const disabled = new Set(stringList(ctx.setting("disabledProviders")));
  for await (const pkg of packageDirectories(ctx)) {
    sources.push({ dir: join(pkg.root, "skills"), scope: pkg.scope, origin: `Package: ${pkg.name} · activation depends on the runtime`,
      plugin: pkg.name, readOnly: true });
  }
  if (runtime === "omp") {
    sources.unshift({ dir: join(user, "managed-skills"), scope: "global", readOnly: true, origin: "Learned by OMP" });
    if (ctx.workspace) {
      for (const name of ["opencode", "codex", "claude"]) add(join(ctx.workspace, `.${name}`), "workspace", `Compatible ${name} skill`, true, disabled.has(name));
    }
  }
  if (runtime === "opencode" || runtime === "omp") {
    for (const name of runtime === "omp" ? [".agent", ".agents"] : [".claude", ".agents"]) {
      const shared = name !== ".claude";
      const from = shared ? "Shared .agents skill" : "Compatible Claude skill";
      add(join(ctx.home, name), "global", from, true, disabled.has("agents") || ctx.setting("skills", "enableAgentsUser") === false);
      for (const dir of ctx.dirs) add(join(dir, name), ctx.scope(dir), from, true,
        disabled.has("agents") || ctx.setting("skills", "enableAgentsProject") === false);
    }
  }
  if (runtime === "antigravity") {
    add(user, "global", "Antigravity personal skill", false);
    add(join(ctx.home, ".agents"), "global", "Shared .agents skill");
    add(join(ctx.home, ".gemini"), "global", "Gemini CLI skill");
    add(join(ctx.home, ".gemini", "antigravity-cli"), "global", "Antigravity CLI skill");
    for (const dir of ctx.dirs.slice().reverse()) add(join(dir, ".agents"), ctx.scope(dir), "Workspace .agents skill", false);
  } else if (runtime === "pi") {
    add(user, "global", "Personal Pi skill", false);
    add(join(ctx.home, ".agents"), "global", "Shared .agents skill");
    for (const dir of ctx.dirs.slice().reverse()) {
      add(join(dir, ".pi"), ctx.scope(dir), "Pi project skill", false);
      add(join(dir, ".agents"), ctx.scope(dir), "Shared .agents skill");
    }
  } else if (runtime === "gemini") {
    add(user, "global", "Gemini personal skill", false);
    add(join(ctx.home, ".agents"), "global", "Shared .agents alias");
    if (ctx.workspace) {
      add(join(ctx.workspace, nativeDir), "workspace", "Gemini project skill", false);
      add(join(ctx.workspace, ".agents"), "workspace", "Shared .agents alias");
    }
  } else {
    const dirs = runtime === "omp" ? [await ctx.nearestOmp()].filter((dir): dir is string => !!dir) : ctx.dirs;
    const native = () => add(user, "global", runtime === "omp" ? "Active OMP profile" : runtime === "codex" ? "Shared .agents skill" : "Personal skill", false);
    if (runtime !== "claude") native();
    for (const dir of runtime === "claude" ? dirs.slice().reverse() : dirs) {
      add(join(dir, nativeDir), ctx.scope(dir), runtime === "codex" ? "Shared .agents skill" : "Project skill", false);
    }
    if (runtime === "claude") native();
    if (ctx.managed && (runtime === "claude" || runtime === "codex")) {
      add(join(ctx.managed, ...(runtime === "claude" ? [".claude"] : [])), "managed", "Administrator skill");
    }
    if (runtime === "codex") sources.push({ dir: join(ctx.global, "skills/.system"), scope: "managed", origin: "Bundled Codex skill", readOnly: true });
  }

  const matches = new Map<string, ResourceFile[]>();
  const aliases: string[] = [];
  for (const source of sources) {
    async function visit(dir: string, depth: number) {
      const entries = await ctx.directory(dir);
      const skill = entries.find((entry) => entry.name === "SKILL.md");
      if (skill && depth) { await collect(join(dir, skill.name)); return; }
      if (depth >= (runtime === "opencode" ? 6 : 1)) return;
      for (const entry of entries) {
        if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
        if (runtime === "claude" && /^(?:synced|anthropic-skills)$/i.test(entry.name)) continue;
        const path = join(dir, entry.name);
        if (entry.isSymbolicLink()) aliases.push(join(path, "SKILL.md"));
        else if (entry.isDirectory()) await visit(path, depth + 1);
        else if (runtime === "opencode" && !depth && entry.name.endsWith(".md")) await collect(path);
      }
    }
    async function collect(path: string) {
      const id = basename(path) === "SKILL.md" ? basename(dirname(path)) : basename(path, ".md");
      const from = source.scope === "global" ? relative(ctx.home, path) : source.scope === "managed" ? id : relative(ctx.workspace!, path);
      const entry = await ctx.add(path, source.scope, `${source.origin} · ${from}`, {
        label: id, readOnly: source.readOnly, status: source.plugin ? "conditional" : "included",
      });
      if (!entry) return;
      let meta: Record<string, unknown>;
      try { meta = splitMarkdown(await readDocument(path, true) ?? "").metadata; }
      catch {
        entry.status = "inactive";
        entry.reason += " · Check the YAML header";
        return;
      }
      if (typeof meta.name === "string" && !["opencode", "claude"].includes(runtime)) entry.label = meta.name;
      if (source.plugin && runtime === "claude") entry.label = `${source.plugin}:${entry.label}`;
      const name = entry.label;
      const config = ctx.setting("skills", "config");
      if (source.disabled || (runtime === "omp" && (meta.enabled === false || stringList(ctx.setting("disabledExtensions")).includes(`skill:${name}`))) ||
          (runtime === "gemini" && stringList(ctx.setting("skills", "disabled")).includes(name)) ||
          (runtime === "claude" && ctx.setting("skillOverrides", name) === "off") ||
          (runtime === "codex" && Array.isArray(config) && config.some((rule) => rule?.enabled === false && (rule.path === path || rule.name === name)))) {
        entry.status = "inactive";
        entry.reason += " · Disabled";
        return;
      }
      const others = matches.get(name) ?? [];
      others.push(entry);
      matches.set(name, others);
    }
    await visit(source.dir, 0);
  }
  await ctx.markAliases(aliases);
  for (const same of matches.values()) {
    if (same.length < 2) continue;
    const chosen = same.at(-1)!;
    for (const file of same) {
      if (runtime === "codex") file.reason += " · Same name, separate skill";
      else if (runtime === "omp") file.reason += " · OMP can namespace variants and collapse identical copies";
      else if (file !== chosen) {
        file.status = "inactive";
        file.reason += ` · ${chosen.reason.split(" · ")[0]} takes priority`;
      } else file.reason += " · Takes priority for this name";
    }
  }
  const targetRoot = ctx.workspace ? join(ctx.workspace, nativeDir) : user;
  const target = join(targetRoot, "skills");
  await ctx.offer(target, "Skill", "review-tests", (name) => join(name, "SKILL.md"),
    "Create only the skill instructions. No scripts will run or be installed.");
  ctx.notes.push("This shows files on disk. Runtime permissions and session options can still limit availability. No scripts are run.");
}
