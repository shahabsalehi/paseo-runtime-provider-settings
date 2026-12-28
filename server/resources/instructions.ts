import { join } from "node:path";
import type { ResourceFile } from "../../shared/resources";
import { readOwnConfigPath } from "../provenance";
import { Discovery, inspectPath, readDocument, safeSegments, stringList } from "./discovery";

function exclude(file: ResourceFile, reason: string) {
  file.status = "inactive";
  file.reason = reason;
}

function guidanceNames(ctx: Discovery, value: unknown) {
  const names = new Set<string>();
  for (const name of stringList(value)) {
    if (safeSegments(name) && !/[/\\]/.test(name) && /\.(?:md|txt|markdown)$/i.test(name)) names.add(name);
    else ctx.notes.push("A configured instruction name is not a plain text or Markdown filename. It was not opened.");
  }
  return [...names];
}

async function codex(ctx: Discovery) {
  const fallback = guidanceNames(ctx, ctx.setting("project_doc_fallback_filenames"));
  const limit = ctx.setting("project_doc_max_bytes");
  let remaining = typeof limit === "number" && limit >= 0 ? limit : 32768;
  const markers = ctx.userSettings.project_root_markers;
  const dirs = await ctx.withinMarkers(markers === undefined ? [".git"] : stringList(markers), true);
  for (const dir of [ctx.global, ...dirs]) {
    let chosen: string | undefined;
    const names = ["AGENTS.override.md", "AGENTS.md", ...(dir === ctx.global ? [] : fallback)];
    for (const name of names) {
      const entry = await ctx.add(join(dir, name), ctx.scope(dir), "First non-empty guidance in this folder.", {
        create: name === "AGENTS.md" || name === "AGENTS.override.md",
      });
      if (!entry?.exists) continue;
      if (chosen) { exclude(entry, `${chosen} takes priority in this folder.`); continue; }
      if (dir !== ctx.global && !remaining) { exclude(entry, "The project instruction byte limit was reached."); continue; }
      const size = (await inspectPath(entry.filePath))?.size ?? 0;
      if (!size || !(await readDocument(entry.filePath))?.trim()) { exclude(entry, "Empty guidance is skipped."); continue; }
      chosen = name;
      if (dir !== ctx.global) {
        entry.reason = size > remaining ? `Only the first ${remaining} bytes fit the project limit.`
          : `${size} bytes of project guidance. Later folders add to this.`;
        remaining = Math.max(0, remaining - size);
      }
    }
  }
  if (ctx.workspace) ctx.notes.push(`Trusted projects only. ${remaining} bytes of project guidance still fit. No trust setting is changed.`);
}

async function opencode(ctx: Discovery) {
  const enabled = (name: string) => /^(?:true|1)$/i.test(ctx.env[name] ?? "");
  const fallback = !enabled("OPENCODE_DISABLE_CLAUDE_CODE_PROMPT") && !enabled("OPENCODE_DISABLE_CLAUDE_CODE");
  const dirs = enabled("OPENCODE_DISABLE_PROJECT_CONFIG") ? [] : ctx.dirs.slice().reverse();
  for (const dir of [ctx.global, ...dirs]) {
    const scope = ctx.scope(dir);
    const native = await ctx.add(join(dir, "AGENTS.md"), scope,
      dir === ctx.global ? "Global guidance loads first." : "Read from this folder toward the registered root. Also used by other agents.", { create: true });
    if (fallback) {
      const path = join(dir === ctx.global ? join(ctx.home, ".claude") : dir, "CLAUDE.md");
      const alt = await ctx.add(path, scope, "Claude fallback · no AGENTS.md here. Edit in Claude Code.", { readOnly: true });
      if (alt && native?.exists) exclude(alt, "AGENTS.md takes priority in this folder.");
    }
  }
  if (!dirs.length && ctx.workspace) ctx.notes.push("Project instructions are disabled on this host.");
  for (const ref of stringList(ctx.setting("instructions"))) {
    if (!safeSegments(ref) || !/\.(?:md|txt|markdown)$/i.test(ref)) {
      ctx.notes.push("A configured pattern, URL or outside reference is left to OpenCode. No external content was loaded.");
      continue;
    }
    for (const dir of dirs.length ? dirs : [ctx.global]) {
      await ctx.add(join(dir, ref), ctx.scope(dir), "Listed in the instructions setting, after automatic guidance.", { readOnly: true });
    }
  }
}

async function claude(ctx: Discovery) {
  const mode = readOwnConfigPath(ctx.userSettings, ["pluginConfigs", "cc-plugin-agents-md@builtin", "options", "instructionFiles"]);
  if (ctx.managed) await ctx.add(join(ctx.managed, "CLAUDE.md"), "managed", "Organization instructions, read only.");
  const user = await ctx.add(join(ctx.global, "CLAUDE.md"), "global", "Your guidance for every project.", { create: true });
  const local: ResourceFile[] = [];
  const shared: ResourceFile[] = [];
  for (const dir of ctx.dirs) {
    for (const name of ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"]) {
      const personal = name === "CLAUDE.local.md";
      const entry = await ctx.add(join(dir, name), personal && dir === ctx.workspace ? "private" : ctx.scope(dir), personal
        ? "Personal notes, read last in this folder. Keep this file out of Git."
        : "Project guidance. More specific folders are read later.", { create: true });
      if (entry?.exists) local.push(entry);
    }
    for (const name of ["AGENTS.md", ".claude/AGENTS.md"]) {
      const agent = await ctx.add(join(dir, name), ctx.scope(dir), "Shared AGENTS.md guidance via the built-in Claude plugin.", { readOnly: true });
      if (agent) shared.push(agent);
    }
  }
  if (mode === "managed-only") {
    for (const file of [user, ...local, ...shared]) if (file?.exists) exclude(file, "Only managed instructions load at launch.");
  } else if (mode === "claude-md" || (mode !== "claude-md-and-agents-md" && local.length)) {
    for (const file of shared) exclude(file, "Claude guidance takes priority over AGENTS.md in this project.");
  }
}

async function omp(ctx: Discovery) {
  const nearest = await ctx.nearestOmp();
  const disabled = new Set(stringList(ctx.setting("disabledProviders")));
  for (const dir of [ctx.global, ...ctx.dirs]) {
    const user = dir === ctx.global;
    const extra = guidanceNames(ctx, readOwnConfigPath(user ? ctx.userSettings : ctx.settings, ["contextFiles", "extra"]));
    const scope = ctx.scope(dir);
    const candidates = [
      ["native", join(dir, user ? "" : ".omp", "AGENTS.md")],
      ...(dir === ctx.workspace ? [["claude", join(dir, ".claude/CLAUDE.md")]] : []),
      ...[".agent", ".agents"].map((name) => ["agents", join(user ? ctx.home : dir, name, "AGENTS.md")]),
      ...(user ? [] : [["agents-md", join(dir, "AGENTS.md")], ["claude-md", join(dir, "CLAUDE.md")]]),
    ];
    let winner: ResourceFile | undefined;
    for (const [source, path] of candidates) {
      const native = source === "native";
      const file = await ctx.add(path, scope, native ? (user ? "Active OMP profile." : "Nearest non-empty .omp folder.")
        : `Compatible ${source} guidance · edit at its source.`, { create: native, readOnly: !native,
          label: user && !native ? path.slice(ctx.home.length + 1) : undefined });
      if (!file?.exists) continue;
      if (disabled.has(source)) exclude(file, `The ${source} source is disabled.`);
      else if (native && !user && dir !== nearest) exclude(file, "A closer non-empty .omp folder owns project guidance.");
      else if (winner) exclude(file, `${winner.label} takes priority at this depth.`);
      else winner = file;
    }
    if (!disabled.has("custom-context")) for (const name of extra) {
      await ctx.add(join(dir, name), scope, "Extra context loads alongside the primary file.", { readOnly: true });
    }
  }
  ctx.notes.push("This shows discovery order. OMP may omit repeated text after it expands imports.");
}

async function gemini(ctx: Discovery) {
  const names = guidanceNames(ctx, ctx.setting("context", "fileName") ?? "GEMINI.md");
  const userNames = guidanceNames(ctx, readOwnConfigPath(ctx.userSettings, ["context", "fileName"]) ?? "GEMINI.md");
  const markers = ctx.setting("context", "memoryBoundaryMarkers");
  const dirs = await ctx.withinMarkers(markers === undefined ? [".git"] : stringList(markers), false);
  for (const dir of [ctx.global, ...dirs]) {
    for (const name of dir === ctx.global ? userNames : names) await ctx.add(join(dir, name), ctx.scope(dir),
      dir === ctx.global ? "Your global context." : "Workspace context, subject to folder trust.", { create: true });
  }
  if (!ctx.workspace) return;
  ctx.notes.push("Gemini can also load guidance when a tool visits a subfolder. Check a folder below without opening any imports.");
  if (ctx.location.folder) {
    if (!safeSegments(ctx.location.folder)) throw new Error("Use a relative folder such as src/api.");
    let dir = ctx.workspace;
    for (const part of ctx.location.folder.split(/[\\/]/)) {
      dir = join(dir, part);
      for (const name of names) await ctx.add(join(dir, name), "workspace", "On demand · only when a tool visits this trusted folder.", { status: "conditional" });
    }
    if (!ctx.files.some((f) => f.status === "conditional")) ctx.notes.push("No additional guidance found in that folder.");
  }
}

async function pi(ctx: Discovery) {
  const sources = [
    { dir: ctx.global, scope: "global" as const, label: "Pi user directory" },
    ...ctx.dirs.slice().reverse().map((dir) => ({ dir: join(dir, ".pi"), scope: ctx.scope(dir), label: dir === ctx.workspace ? "Project" : "Parent project" })),
  ];
  for (const source of sources) {
    for (const [name, label] of [["SYSTEM.md", "System instructions"], ["APPEND_SYSTEM.md", "Additional instructions"]]) {
      await ctx.add(join(source.dir, name), source.scope, `${source.label} · Pi instructions; project files require trust.`,
        { create: source.scope !== "parent", label });
    }
  }
  ctx.notes.push("Pi reads SYSTEM.md and APPEND_SYSTEM.md as text. This view does not expand templates or run extensions.");
}

async function antigravity(ctx: Discovery) {
  const home = join(ctx.home, ".gemini");
  for (const [dir, origin] of [[home, "Antigravity global guidance"], [ctx.global, "Antigravity config guidance"]] as const) {
    for (const name of ["AGENTS.md", "GEMINI.md"]) {
      await ctx.add(join(dir, name), "global", origin, { create: true, label: name });
    }
  }
  for (const dir of ctx.dirs.slice().reverse()) {
    for (const path of [join(dir, "AGENTS.md"), join(dir, "GEMINI.md"), join(dir, ".agents/AGENTS.md"), join(dir, ".agents/GEMINI.md")]) {
      await ctx.add(path, ctx.scope(dir), "Antigravity project guidance · trust required.", { create: dir === ctx.workspace });
    }
  }
  ctx.notes.push("Antigravity loads AGENTS.md and GEMINI.md cumulatively. Project guidance remains subject to workspace trust.");
}

export async function discoverInstructions(ctx: Discovery) {
  switch (ctx.driver.id) {
    case "codex": return codex(ctx);
    case "opencode": return opencode(ctx);
    case "claude": return claude(ctx);
    case "omp": return omp(ctx);
    case "gemini": return gemini(ctx);
    case "pi": return pi(ctx);
    case "antigravity": return antigravity(ctx);
  }
}
