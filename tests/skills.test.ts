import assert from "node:assert/strict";
import { readFile, stat, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fixture } from "./resource-fixture";

const skill = (name: string) => `---\nname: ${name}\ndescription: Check changes # preserve\nmetadata:\n  custom: yes\n---\nRead the tests first.\n`;

test("Codex keeps both same-name skills, collapses linked aliases and edits only the chosen SKILL.md", async (t) => {
  const { service, home, workspace, put, local } = await fixture(t, "skills", "codex");
  const user = await put(home, ".agents/skills/check/SKILL.md", skill("check"));
  const filePath = await put(workspace, ".agents/skills/check/SKILL.md", skill("check"));
  await symlink(dirname(user), join(workspace, ".agents/skills/alias"));
  const sidecars = await Promise.all(["agents/openai.yaml", "scripts/run.sh", "references/doc.md"].map((name) => put(dirname(filePath), name, "untouched")));
  const { files } = await service.list(local);
  assert.deepEqual(files.map((file) => file.filePath), [user, filePath]);
  assert.match(files[0]!.reason, /linked from/);
  assert.ok(files.every((f) => f.status === "included" && f.reason.includes("Same name")));
  const { revision } = await service.open({ ...local, filePath });
  const input = { ...local, filePath, revision, fields: { description: "Review the changes", body: "Use the checklist.\n" } };
  const content = await service.preview(input);
  assert.match(content, /description: Review the changes # preserve/);
  assert.match(content, /custom: yes/);
  assert.match(content, /Use the checklist/);
  assert.equal(await readFile(filePath, "utf8"), skill("check"));
  await assert.rejects(service.save({ ...input, content: "unreviewed" }), /Review/);
  await service.save({ ...input, content });
  assert.equal(await readFile(user, "utf8"), skill("check"));
  for (const path of sidecars) assert.equal(await readFile(path, "utf8"), "untouched");
});

test("Gemini shared alias outranks workspace, user and packaged copies without importing an extension", async (t) => {
  const { service, global, workspace, put, local } = await fixture(t, "skills", "gemini");
  await put(global, "extensions/example/gemini-extension.json", '{"name":"example"}');
  const pkg = await put(global, "extensions/example/skills/check/SKILL.md", skill("check"));
  await put(global, "skills/check/SKILL.md", skill("check"));
  await put(workspace, ".gemini/skills/check/SKILL.md", skill("check"));
  const alias = await put(workspace, ".agents/skills/check/SKILL.md", skill("check"));
  const { files } = await service.list(local);
  assert.deepEqual(files.filter((file) => file.status !== "inactive").map((file) => file.filePath), [alias]);
  assert.equal(files.find((f) => f.filePath === alias)?.writable, false);
  assert.match(files.find((f) => f.filePath === pkg)!.reason, /Package: example/);
  await assert.rejects(service.save({ ...local, filePath: pkg, revision: "x", content: "no" }), /read-only/);
});

test("Claude creates one named skill only after preview, rejects traversal, clobber and missing metadata", async (t) => {
  const { service, global, user } = await fixture(t, "skills", "claude");
  const location = { ...user, newName: "check", filePath: "" };
  for (const name of ["name/../../other", ".env", "synced", "anthropic-skills"]) {
    await assert.rejects(service.open({ ...location, newName: name }), /short name/);
  }
  const { file, revision } = await service.open(location);
  assert.equal(file.filePath, join(global, "skills/check/SKILL.md"));
  const input = { ...location, filePath: file.filePath, revision, fields: { body: "Run the first step." } };
  await assert.rejects(service.preview(input), /When to use it is required/);
  const draft = { ...input, fields: { ...input.fields, description: "Check the build" } };
  const content = await service.preview(draft);
  await assert.rejects(stat(file.filePath), { code: "ENOENT" });
  const saved = await service.save({ ...draft, content });
  assert.ok(saved);
  assert.equal(saved.content, "---\nname: check\ndescription: Check the build\n---\nRun the first step.");
  await assert.rejects(service.open(location), /unavailable/);
});

test("OpenCode derives IDs for grouped and flat Markdown and OMP shows the active profile and disabled skills", async (t) => {
  const oc = await fixture(t, "skills", "opencode");
  await oc.put(oc.workspace, ".opencode/skills/team/test/SKILL.md", skill("Display Name"));
  await oc.put(oc.workspace, ".opencode/skills/flat.md", skill("Another Title"));
  assert.deepEqual((await oc.service.list(oc.local)).files.map((f) => f.label).sort(), ["flat", "test"]);
  const omp = await fixture(t, "skills", "omp", { OMP_PROFILE: "build" });
  await omp.put(omp.global, "skills/check/SKILL.md", skill("check"));
  await omp.put(omp.workspace, ".omp/skills/off/SKILL.md", skill("off").replace("name: off", "name: off\nenabled: false"));
  const { files } = await omp.service.list(omp.local);
  assert.match(files[0]!.reason, /Active OMP profile.*profiles.build.agent/);
  assert.equal(files[1]!.status, "inactive");
});
