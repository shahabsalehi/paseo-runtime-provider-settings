import assert from "node:assert/strict";
import { readFile, stat, symlink } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fixture } from "./resource-fixture";

function command(action: string) {
  return JSON.stringify({ hooks: { SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: action, timeout: 12 }] }] } });
}

test("Codex lists standalone and duplicate hooks without config.toml and edits only the chosen handler", async (t) => {
  const { service, global, workspace, managed, put, user, local } = await fixture(t, "hooks", "codex");
  const marker = join(workspace, "never-run");
  const script = await put(global, "hooks/check.js", `require('fs').writeFileSync('${marker}', 'bad')`);
  const body = command(`node "${script}"`);
  const filePath = await put(global, "hooks.json", body);
  const project = await put(workspace, ".codex/hooks.json", command("node missing.js"));
  const policy = await put(managed, "codex/hooks.json", command("node missing.js"));
  const { files } = await service.list(local);
  assert.ok(files.some((row) => row.filePath === script && !row.writable && row.group === "Referenced scripts"));
  assert.ok(files.some((row) => row.filePath === policy && !row.writable));
  const shared = files.find((row) => row.filePath === project)!;
  assert.match(shared.reason, /3 registrations/);
  assert.match(shared.reason, /Unresolved script/);
  assert.equal(shared.writable, false);
  const target = { ...user, filePath, itemId: "SessionStart:0:0" };
  const { revision } = await service.open(target);
  await assert.rejects(service.preview({ ...target, revision, fields: { action: " " } }), /required/);
  await assert.rejects(service.preview({ ...target, revision, fields: { timeout: "-12" } }), /positive/);
  const change = { ...target, revision, fields: { timeout: "30" } };
  const content = await service.preview(change);
  assert.equal(await readFile(filePath, "utf8"), body);
  await service.save({ ...change, content });
  assert.equal(JSON.parse(await readFile(filePath, "utf8")).hooks.SessionStart[0].hooks[0].timeout, 30);
  assert.equal(await readFile(policy, "utf8"), command("node missing.js"));
  await assert.rejects(stat(join(global, "config.toml")), { code: "ENOENT" });
  await assert.rejects(stat(marker), { code: "ENOENT" });
  const config = await put(global, "config.toml", '# preserve\n[[hooks.SessionStart]]\nmatcher = "startup"\n[[hooks.SessionStart.hooks]]\ntype = "command"\ncommand = "node missing.js"\n');
  const inline = await service.open({ ...target, filePath: config });
  assert.match(inline.file.reason, /3 registrations/);
  const edit = { ...target, filePath: config, revision: inline.revision, fields: { action: "node alternative.js" } };
  await service.save({ ...edit, content: await service.preview(edit) });
  assert.match(await readFile(config, "utf8"), /# preserve[\s\S]*alternative.js/);
  await assert.rejects(stat(marker), { code: "ENOENT" });
});

test("Claude keeps manual workflows distinct and never exposes outside scripts, links or sibling secrets", async (t) => {
  const { service, global, managed, home, put, user } = await fixture(t, "hooks", "claude");
  const workflow = await put(global, "workflows/check.js", "throw new Error('manual only')");
  const outside = await put(home, "private.js", "throw new Error('never open')");
  const data = JSON.parse(command(`node ${outside}`));
  data.env = { API_KEY: "hidden-example" };
  data.hooks.SessionStart[0].hooks.push({ type: "command", command: "node link.js" });
  const filePath = await put(global, "settings.json", JSON.stringify(data));
  await symlink(outside, join(global, "link.js"));
  const admin = await put(managed, "managed-settings.json", command("node managed.js"));
  const list = await service.list(user);
  assert.equal(list.files.find((row) => row.filePath === workflow)?.group, "Manual workflows");
  assert.equal(list.files.find((row) => row.filePath === admin)?.writable, false);
  assert.equal(list.files.filter((row) => row.filePath === filePath && row.reason.includes("Unresolved script")).length, 2);
  await assert.rejects(service.open({ ...user, filePath: outside }), /unavailable/);
  const target = { ...user, filePath, itemId: "SessionStart:0:1" };
  const doc = await service.open(target);
  assert.doesNotMatch(JSON.stringify({ doc, list }), /hidden-example|never open/);
  const edit = { ...target, revision: doc.revision, fields: { timeout: "25" } };
  await service.save({ ...edit, content: await service.preview(edit) });
  assert.equal(JSON.parse(await readFile(filePath, "utf8")).env.API_KEY, "hidden-example");
});

test("Gemini package hooks are locked, OMP pre/post factories are never imported", async (t) => {
  const gemini = await fixture(t, "hooks", "gemini");
  const extension = join(gemini.global, "extensions/inspect");
  await gemini.put(extension, "gemini-extension.json", '{"name":"inspect"}');
  const filePath = await gemini.put(extension, "hooks/hooks.json", command("node ${extensionPath}/scripts/start.js"));
  const script = await gemini.put(extension, "scripts/start.js", "throw new Error('not a module to load')");
  const { files } = await gemini.service.list(gemini.user);
  assert.equal(files.find((f) => f.filePath === filePath)?.writable, false);
  assert.equal(files.find((f) => f.filePath === script)?.group, "Referenced scripts");
  const omp = await fixture(t, "hooks", "omp", { OMP_PROFILE: "development" });
  const marker = join(omp.workspace, "must-not-exist");
  const action = `require('node:fs').writeFileSync('${marker}', 'loaded')`;
  await omp.put(omp.global, "hooks/pre/before.ts", action);
  await omp.put(omp.workspace, ".omp/hooks/post/after.js", action);
  await omp.put(omp.workspace, ".omp/hooks/skipped.js", action);
  const list = await omp.service.list(omp.local);
  assert.deepEqual(list.files.map((row) => row.label), ["pre · before.ts", "post · after.js"]);
  for (const file of list.files) {
    const opened = await omp.service.open({ ...omp.local, filePath: file.filePath });
    assert.equal(opened.file.writable, false);
    assert.equal(opened.content, action);
  }
  await assert.rejects(stat(marker), { code: "ENOENT" });
});
