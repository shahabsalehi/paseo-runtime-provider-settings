import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { TomlCodec } from "../server/codecs/toml";
import { fixture } from "./resource-fixture";

test("OpenCode shows nested slash names and inline conflicts; command text stays literal", async (t) => {
  const { service, workspace, global, put, local } = await fixture(t, "commands", "opencode");
  const user = await put(global, "commands/team/review.md", "global");
  const filePath = await put(workspace, ".opencode/commands/team/review.md", "---\nagent: worker # preserve\ncustom: yes\n---\nOld");
  await put(workspace, "opencode.jsonc", '{"commands":{"team/review":{"template":"inline"}}}');
  const { files } = await service.list(local);
  assert.equal(files[0]!.label, "/team/review");
  assert.match(files[0]!.reason, /inline/);
  assert.equal(files.find((f) => f.filePath === user)?.status, "inactive");
  const { revision } = await service.open({ ...local, filePath });
  const marker = join(workspace, "not-created");
  const body = 'Review $ARGUMENTS\n@file.md !`touch ' + marker + '`';
  const input = { ...local, filePath, revision, fields: { body, description: "Review" } };
  const content = await service.preview(input);
  await service.save({ ...input, content });
  assert.ok((await readFile(filePath, "utf8")).endsWith(body));
  assert.match(content, /agent: worker # preserve\ncustom: yes/);
  assert.equal(await readFile(user, "utf8"), "global");
  await assert.rejects(stat(marker), { code: "ENOENT" });
});

test("Gemini namespaces nested TOML commands, keeps placeholders and warns about malformed and packaged collisions", async (t) => {
  const { service, global, workspace, put, local } = await fixture(t, "commands", "gemini");
  const filePath = await put(workspace, ".gemini/commands/team/review.toml", '# keep\nprompt = "old"\n');
  await put(global, "extensions/pkg/gemini-extension.json", "{}");
  const pkg = await put(global, "extensions/pkg/commands/team/review.toml", 'prompt = "package"');
  const bad = await put(workspace, ".gemini/commands/bad.toml", "prompt = [");
  const { files } = await service.list(local);
  assert.equal(files.find((f) => f.filePath === filePath)?.label, "/team:review");
  assert.match(files.find((f) => f.filePath === pkg)!.reason, /Name also used/);
  assert.equal(files.find((f) => f.filePath === bad)?.writable, false);
  const { revision } = await service.open({ ...local, filePath });
  const prompt = "Review {{args}}\n@{README.md} !{echo sample}";
  const input = { ...local, filePath, revision, fields: { prompt } };
  const content = await service.preview(input);
  await service.save({ ...input, content });
  assert.match(content, /# keep/);
  assert.equal(new TomlCodec().parse(await readFile(filePath, "utf8")).data.prompt, prompt);
});

test("Claude identifies same-name skills; Codex offers no legacy command files", async (t) => {
  const claude = await fixture(t, "commands", "claude");
  await claude.put(claude.global, "commands/check.md", "Check");
  await claude.put(claude.global, "skills/check/SKILL.md", "Check");
  assert.match((await claude.service.list(claude.user)).files[0]!.reason, /skill takes priority/);
  const codex = await fixture(t, "commands", "codex");
  await assert.rejects(codex.service.list({ ...codex.user, newName: "check" }), /not available/);
});

test("Only nested-capable runtimes accept safe slash paths; OMP targets its active profile", async (t) => {
  for (const id of ["claude", "opencode", "gemini", "omp"]) {
    const { service, global, user } = await fixture(t, "commands", id, { OMP_PROFILE: "build" });
    const create = (newName: string) => service.open({ ...user, newName, filePath: "" });
    for (const bad of ["../escape", "test//name", "/absolute", "foo\\bar"]) await assert.rejects(create(bad), /short name/);
    if (id === "omp") await assert.rejects(create("team/check"), /short name/);
    const { file } = await create(id === "omp" ? "check" : "team/check");
    assert.equal(file.filePath, join(global, "commands", id === "omp" ? "check.md" : id === "gemini" ? "team/check.toml" : "team/check.md"));
  }
});
