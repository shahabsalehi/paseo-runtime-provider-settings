import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fixture } from "./resource-fixture";

test("Codex compares literal prefixes and alternatives by most restrictive match, without executing the sample", async (t) => {
  const { service, global, workspace, project, managed, put, user, local } = await fixture(t, "approvals", "codex");
  const marker = join(workspace, "never-run");
  const exampleCommand = `touch "${marker}"`;
  const filePath = await put(global, "rules/one.rules", '# user policy\nprefix_rule(pattern=["touch"], decision="allow")\nprefix_rule(\n pattern=[["touch", "echo"]], # alternatives\n decision="prompt",\n)\n');
  const admin = await put(managed, "codex/rules/admin.rules", "prefix_rule(pattern=['other'], decision='forbidden')\n");
  const other = await put(project, ".codex/rules/parent.rules", `prefix_rule(pattern=["touch", "${marker}"], decision="forbidden")`);
  const list = await service.list({ ...local, exampleCommand });
  assert.ok(list.notes.some((n) => n.includes("matching prefix: prompt")));
  assert.equal(list.files.find((f) => f.filePath === admin)?.writable, false);
  assert.equal(list.files.find((f) => f.filePath === other)?.status, "inactive");
  const config = `[projects."${project}"]\ntrust_level = "trusted"\n`;
  await put(global, "config.toml", config);
  const trusted = await service.list({ ...local, exampleCommand });
  assert.ok(trusted.notes.some((n) => n.includes("matching prefix: forbidden")));
  const target = { ...user, filePath };
  const { revision } = await service.open(target);
  await assert.rejects(service.preview({ ...target, revision, fields: { decision0: "skip" } }), /valid value/);
  const change = { ...target, revision, fields: { decision0: "forbidden" } };
  const content = await service.preview(change);
  assert.match(content, /decision="forbidden"/);
  assert.doesNotMatch(await readFile(filePath, "utf8"), /forbidden/);
  await service.save({ ...change, content });
  assert.match(await readFile(filePath, "utf8"), /# alternatives/);
  assert.equal(await readFile(join(global, "config.toml"), "utf8"), config);
  await assert.rejects(stat(marker), { code: "ENOENT" });
});

test("Codex preserves inline assertions and refuses unsupported or malformed rules without partial edits", async (t) => {
  const { service, global, put, user } = await fixture(t, "approvals", "codex");
  const text = 'prefix_rule(pattern=["git","status"],match=["git status"],not_match=[["git","pull"]])';
  const filePath = await put(global, "rules/base.rules", text);
  const target = { ...user, filePath };
  const { revision } = await service.open(target);
  await assert.rejects(service.preview({ ...target, revision, fields: { prefix0: "git" } }), /valid examples/);
  const prompt = await service.preview({ ...target, revision, fields: { decision0: "prompt" } });
  assert.match(prompt, /decision = "prompt"/);
  assert.equal(await readFile(filePath, "utf8"), text);
  for (const bad of [text + "\nload('external')", 'prefix_rule(pattern=[],decision="allow")', text + "\nprefix_rule(", 'prefix_rule(pattern=["git"],decision="maybe")']) {
    await put(global, "rules/base.rules", bad);
    const opened = await service.open(target);
    assert.equal(opened.file.writable, false);
    await assert.rejects(service.save({ ...target, revision: opened.revision, content: text }));
    assert.equal(await readFile(filePath, "utf8"), bad);
  }
});

test("Gemini user priority is bounded, workspace policies are ineffective, admin and invalid rules are locked", async (t) => {
  const { service, global, managed, workspace, put, user, local } = await fixture(t, "approvals", "gemini");
  const source = '# preserve\n[[rule]]\ntoolName = "read_file"\ndecision = "deny"\npriority = 30\n';
  const filePath = await put(global, "policies/user.toml", source + source.replace("30", "10").replace("deny", "ask_user"));
  const admin = await put(managed, "gemini/policies/org.toml", source);
  const project = await put(workspace, ".gemini/policies/project.toml", source);
  const bad = await put(global, "policies/broken.toml", source.replace("30", "1000"));
  const { files } = await service.list(local);
  assert.match(files.find((f) => f.filePath === project)!.reason, /no effect in Gemini CLI 0.74.1/);
  assert.equal(files.find((f) => f.filePath === project)?.status, "inactive");
  assert.equal(files.find((f) => f.filePath === admin)?.writable, false);
  assert.equal((await service.open({ ...user, filePath: bad })).file.writable, false);
  const target = { ...user, filePath };
  const opened = await service.open(target);
  assert.match(opened.file.reason, /priority 30[\s\S]*priority 10/);
  const change = { ...target, revision: opened.revision, fields: { priority1: "999" } };
  await assert.rejects(service.preview({ ...change, fields: { priority1: "1000" } }), /999/);
  const content = await service.preview(change);
  assert.doesNotMatch(await readFile(filePath, "utf8"), /999/);
  const saved = await service.save({ ...change, content });
  assert.ok(saved);
  assert.match(saved.file.reason, /priority 999[\s\S]*priority 30/);
  assert.match(await readFile(filePath, "utf8"), /# preserve/);
  assert.equal(await readFile(admin, "utf8"), source);
  assert.equal(await readFile(project, "utf8"), source);
});
