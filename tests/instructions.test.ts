import assert from "node:assert/strict";
import { link, readFile, readdir, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fixture } from "./resource-fixture";

test("Claude shows managed, personal and project guidance, never expands imports, and updates one file", async (t) => {
  const { service, managed, global, project, workspace, backupDir, put, local } = await fixture(t, "instructions", "claude");
  const policy = await put(managed, "CLAUDE.md", "Organization");
  const personal = await put(global, "CLAUDE.md", "My preferences\r\n");
  const parent = await put(project, "CLAUDE.md", "Project guidance\n");
  const filePath = await put(workspace, ".claude/CLAUDE.md", "@../other.md\nReview tests");
  await put(project, "other.md", "Not imported");
  await put(workspace, "AGENTS.md", "Fallback");
  const { files } = await service.list(local);
  assert.deepEqual(files.filter((file) => file.status === "included").map((file) => file.filePath), [policy, personal, parent, filePath]);
  for (const entry of files.filter((file) => [policy, personal, parent].includes(file.filePath))) {
    await assert.rejects(service.save({ ...local, filePath: entry.filePath, content: "no", revision: "x" }), /read-only/);
  }
  const opened = await service.open({ ...local, filePath });
  assert.deepEqual(opened.references, ["../other.md"]);
  assert.equal(opened.content, "@../other.md\nReview tests");
  const change = { ...local, filePath, revision: opened.revision, content: "Apply the naming convention.\n" };
  await service.save(change);
  assert.equal(await readFile(filePath, "utf8"), change.content);
  assert.equal(await readFile(parent, "utf8"), "Project guidance\n");
  assert.equal(await readFile(personal, "utf8"), "My preferences\r\n");
  assert.equal(await readFile(join(backupDir, (await readdir(backupDir))[0]!), "utf8"), opened.content);
  await assert.rejects(service.save({ ...change, content: "stale" }), /changed on disk/);
  const path = join(workspace, "CLAUDE.local.md");
  const { revision } = await service.open({ ...local, filePath: path });
  const saves = await Promise.allSettled(["First", "Second"].map((content) => service.save({ ...local, filePath: path, revision, content })));
  assert.equal(saves.filter((s) => s.status === "fulfilled").length, 1);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
});

test("Codex override, fallback and remaining bytes are evaluated root to leaf, independently of global text", async (t) => {
  const { service, global, project, workspace, put, local } = await fixture(t, "instructions", "codex");
  await put(global, "config.toml", 'project_doc_max_bytes = 8\nproject_doc_fallback_filenames = ["TEAM.md", "../private.md"]\n');
  await put(global, "AGENTS.md", "Not part of the project limit");
  await put(project, "AGENTS.override.md", "first");
  await put(project, "AGENTS.md", "ignored");
  await put(workspace, "AGENTS.override.md", "");
  const path = await put(workspace, "TEAM.md", "longer than remaining");
  const { files } = await service.list(local);
  assert.deepEqual(files.filter((f) => f.status === "included").map((f) => f.label), ["AGENTS.md", "../AGENTS.override.md", "TEAM.md"]);
  assert.match(files.find((f) => f.filePath === path)!.reason, /first 3 bytes/);
  await put(global, "config.toml", "project_doc_max_bytes = 0\n");
  assert.equal((await service.list(local)).files.filter((f) => f.status === "included").length, 1);
});

test("OpenCode falls back independently in each directory; never fetches a configured URL", async (t) => {
  const { service, home, global, project, workspace, put, local } = await fixture(t, "instructions", "opencode");
  await put(home, ".claude/CLAUDE.md", "global");
  await put(global, "opencode.jsonc", '{"instructions":["https://example.invalid/never.md", "guide.md"]}');
  await put(project, "AGENTS.md", "parent");
  await put(project, "CLAUDE.md", "should not apply");
  await put(workspace, "CLAUDE.md", "child");
  await put(workspace, "guide.md", "extra");
  const { files, notes } = await service.list(local);
  assert.deepEqual(files.filter((f) => f.status === "included").map((f) => f.label), ["CLAUDE.md", "CLAUDE.md", "../AGENTS.md", "guide.md"]);
  assert.ok(notes.some((note) => note.includes("URL")));
  assert.equal(files.find((f) => f.label === "../CLAUDE.md")?.status, "inactive");
});

test("OMP uses the active profile and stops looking for native instructions at the closest nonempty .omp", async (t) => {
  const { service, global, project, workspace, put, local } = await fixture(t, "instructions", "omp", { OMP_PROFILE: "release" });
  assert.match(global, /profiles.release.agent$/);
  await put(global, "AGENTS.md", "profile");
  const parent = await put(project, ".omp/AGENTS.md", "parent");
  const other = await put(workspace, "CLAUDE.md", "compatible");
  const included = async () => (await service.list(local)).files.filter((f) => f.status === "included").map((f) => f.filePath);
  assert.ok((await included()).includes(parent));
  await put(workspace, ".omp/config.yml", "{}\n");
  assert.deepEqual(await included(), [join(global, "AGENTS.md"), other]);
  const native = await put(workspace, ".omp/AGENTS.md", "native");
  assert.deepEqual(await included(), [join(global, "AGENTS.md"), native]);
});

test("Gemini previews only a chosen descendant and never reads a configured name outside the scope", async (t) => {
  const { service, global, workspace, put, local } = await fixture(t, "instructions", "gemini");
  await put(global, "settings.json", '{"context":{"fileName":["TEAM.md", "GEMINI.md", "../escape.md", ".env"]}}');
  await put(workspace, "TEAM.md", "always");
  const filePath = await put(workspace, "src/GEMINI.md", "@./README.md\n");
  const nested = { ...local, folder: "src/api" };
  await assert.rejects(service.open({ ...local, filePath }), /unavailable/);
  assert.equal((await service.list(nested)).files.find((f) => f.filePath === filePath)?.status, "conditional");
  assert.deepEqual((await service.open({ ...nested, filePath })).references, ["./README.md"]);
  await assert.rejects(service.list({ ...local, folder: "src/../../private" }), /relative folder/);
});

test("Unavailable runtimes, unrelated files, symlinks, hard links and credentials cannot be opened through guidance", async (t) => {
  const { service, home, workspace, put, local } = await fixture(t, "instructions", "claude");
  const other = await put(home, "unrelated.md", "outside");
  const filePath = join(workspace, "CLAUDE.md");
  await assert.rejects(service.list({ ...local, providerId: "codex" }), /not available/);
  await assert.rejects(service.list({ ...local, workspacePath: home }), /Access denied/);
  await assert.rejects(service.open({ ...local, filePath: other }), /unavailable/);
  const { revision } = await service.open({ ...local, filePath });
  await symlink(other, filePath);
  await link(other, join(workspace, "CLAUDE.local.md"));
  await assert.rejects(service.save({ ...local, filePath, revision, content: "no" }), /unavailable/);
  await assert.rejects(service.open({ ...local, filePath: join(workspace, "CLAUDE.local.md") }), /unavailable/);
  assert.equal(await readFile(other, "utf8"), "outside");
  const sensitive = await put(workspace, ".claude/CLAUDE.md", "API_KEY=private-sample");
  const masked = await service.open({ ...local, filePath: sensitive });
  assert.doesNotMatch(JSON.stringify(masked), /private-sample/);
  assert.equal(masked.file.writable, false);
  await writeFile(sensitive, "ordinary guidance");
  const edit = await service.open({ ...local, filePath: sensitive });
  await assert.rejects(service.save({ ...local, filePath: sensitive, revision: edit.revision, content: "Bearer example" }), /credentials/);
});
