import assert from "node:assert/strict";
import { readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { fixture } from "./resource-fixture";

test("Claude keeps contexts independent, flags equivalent chords and only edits the selected entry", async (t) => {
  const { service, global, user, local, put } = await fixture(t, "shortcuts", "claude");
  const source = { $docs: "https://example.invalid", bindings: [
    { context: "Chat", bindings: { "ctrl+e": "chat:externalEditor", "ctrl+k ctrl+s": "chat:submit", "ctrl+s": null } },
    { context: "Global", bindings: { "CTRL+E": "app:toggleTodos" } },
    { context: "Chat", bindings: { "control+E": "chat:stash" } },
  ] };
  const filePath = await put(global, "keybindings.json", JSON.stringify(source));
  const { files } = await service.list(user);
  assert.deepEqual(files.filter((file) => file.reason.includes("Duplicate")).map((file) => file.itemId), ["0:ctrl+e", "2:control+E"]);
  assert.ok(files.some((file) => file.group === "Global" && !file.reason.includes("Duplicate")));
  assert.ok((await service.list(local)).files.every((file) => !file.writable));
  const target = { ...user, filePath, itemId: "0:ctrl+e" };
  const { revision } = await service.open(target);
  const input = { ...target, revision, fields: { key: "ctrl+shift+e" } };
  await assert.rejects(service.preview({ ...input, fields: { key: "Control+K Ctrl+S" } }), /Already assigned/);
  await assert.rejects(service.preview({ ...input, fields: { key: "ctrl+c" } }), /reserved/);
  await assert.rejects(service.preview({ ...input, fields: { key: "ctrl+" } }), /syntax/);
  await assert.rejects(service.preview({ ...input, fields: { "action.Chat": "app:toggleTodos" } }), /valid value/);
  const content = await service.preview(input);
  assert.match(content, /ctrl\+shift\+e/);
  await service.save({ ...input, content });
  const changed = JSON.parse(await readFile(filePath, "utf8"));
  assert.deepEqual(changed.bindings[0].bindings, { "ctrl+shift+e": "chat:externalEditor", "ctrl+k ctrl+s": "chat:submit", "ctrl+s": null });
  assert.deepEqual(changed.bindings.slice(1), source.bindings.slice(1));
  assert.equal(changed.$docs, source.$docs);
  const unbind = { ...target, itemId: "0:ctrl+s" };
  const reset = { ...unbind, revision: (await service.open(unbind)).revision, fields: { "action.Chat": "Reset to default" } };
  await service.save({ ...reset, content: await service.preview(reset) });
  assert.deepEqual(JSON.parse(await readFile(filePath, "utf8")).bindings[0].bindings, { "ctrl+shift+e": "chat:externalEditor", "ctrl+k ctrl+s": "chat:submit" });
});

test("new Claude shortcut creates only the target block and literal command name, disable is distinct from reset", async (t) => {
  const { service, global, user } = await fixture(t, "shortcuts", "claude");
  const target = { ...user, filePath: join(global, "keybindings.json"), itemId: "new" };
  const first = await service.open(target);
  const fields = { context: "Chat", "action.Chat": "Run a slash command", command: "compact", key: "alt+g" };
  const input = { ...target, revision: first.revision, fields };
  await assert.rejects(service.preview({ ...input, fields: { ...fields, command: "compact; echo hi" } }), /command name/);
  await service.save({ ...input, content: await service.preview(input) });
  const second = { ...target, revision: (await service.open(target)).revision, fields: { context: "Settings", "action.Settings": "Disable this key", key: "alt+g" } };
  await service.save({ ...second, content: await service.preview(second) });
  assert.deepEqual(JSON.parse(await readFile(target.filePath, "utf8")), { bindings: [
    { context: "Chat", bindings: { "alt+g": "command:compact" } }, { context: "Settings", bindings: { "alt+g": null } },
  ] });
});

test("resetting a named OMP override restores inherited alternatives without editing the default profile", async (t) => {
  const { service, home, global, user, put } = await fixture(t, "shortcuts", "omp", { OMP_PROFILE: "build" });
  const lower = "app.model.select: [Alt+M, Ctrl+G]\ntui.input.submit: Enter\n";
  const inherited = await put(home, ".omp/agent/keybindings.yml", lower);
  const filePath = await put(global, "keybindings.yaml", "app.model.select: Ctrl+M\napp.plan.toggle: [Shift+Alt+P] # keep\n");
  const target = { ...user, filePath, itemId: "app.model.select" };
  const opened = await service.open(target);
  assert.match(opened.file.details!, /Reset restores Alt\+M, Ctrl\+G/);
  const update = { ...target, revision: opened.revision, fields: { keys: "Super+M\nAlt+F1" } };
  await assert.rejects(service.preview({ ...update, fields: { keys: "alt+shift+p" } }), /already assigned/);
  await assert.rejects(service.preview({ ...update, fields: { keys: "Esc\nEscape" } }), /already assigned/);
  await assert.rejects(service.preview({ ...update, fields: { keys: "Alt+NoSuchKey" } }), /syntax/);
  await service.save({ ...update, content: await service.preview(update) });
  assert.deepEqual(parse(await readFile(filePath, "utf8"))["app.model.select"], ["Super+M", "Alt+F1"]);
  const reset = { ...target, revision: (await service.open(target)).revision, fields: { mode: "Reset" } };
  await service.save({ ...reset, content: await service.preview(reset) });
  const after = await readFile(filePath, "utf8");
  assert.deepEqual(parse(after), { "app.plan.toggle": ["Shift+Alt+P"] });
  assert.match(after, /# keep/);
  const active = (await service.list(user)).files.filter((f) => f.itemId === target.itemId);
  assert.deepEqual(active.map((f) => [f.status, f.writable, f.filePath]), [["included", false, inherited]]);
  assert.match(active[0]!.label, /Alt\+M, Ctrl\+G/);
  await assert.rejects(service.save({ ...reset, filePath: inherited, content: "" }), /read-only/);
  assert.equal(await readFile(inherited, "utf8"), lower);
});

test("OMP detects canonical duplicates and can disable or reset the only custom action without stale drafts", async (t) => {
  const { service, global, user, put } = await fixture(t, "shortcuts", "omp");
  const filePath = await put(global, "keybindings.yml", 'app.plan.toggle: "Shift+?"\napp.history.search: "?"\n');
  assert.equal((await service.list(user)).files.filter((row) => row.reason.includes("Duplicate")).length, 2);
  await writeFile(filePath, "{}\n");
  const target = { ...user, filePath, itemId: "new" };
  const add = { ...target, revision: (await service.open(target)).revision, fields: { action: "app.history.search", mode: "Disable" } };
  await assert.rejects(service.preview({ ...add, fields: { ...add.fields, action: "app.notAnAction" } }), /valid value/);
  const content = await service.preview(add);
  await service.save({ ...add, content });
  assert.deepEqual(parse(await readFile(filePath, "utf8")), { "app.history.search": [] });
  await assert.rejects(service.save({ ...add, content }), /changed/);
  const action = { ...target, itemId: "app.history.search" };
  const reset = { ...action, revision: (await service.open(action)).revision, fields: { mode: "Reset" } };
  await service.save({ ...reset, content: await service.preview(reset) });
  assert.deepEqual(parse(await readFile(filePath, "utf8")), {});
  assert.deepEqual((await service.list(user)).files.map((f) => f.label), ["Add shortcut"]);
});

test("malformed or linked shortcut definitions are never rewritten as a blank keymap", async (t) => {
  for (const id of ["claude", "omp"]) {
    const { service, home, global, user, put } = await fixture(t, "shortcuts", id);
    const filename = id === "omp" ? "keybindings.yml" : "keybindings.json";
    const bad = id === "omp" ? "app.plan.toggle: [Ctrl+U, 17]" : '{"bindings":[{"context":"Chat","bindings":{"alt+g":17}}]}';
    const filePath = await put(global, filename, bad);
    const list = await service.list(user);
    assert.equal(list.files.length, 0);
    assert.match(list.notes.join(" "), /malformed/);
    await assert.rejects(service.open({ ...user, filePath, itemId: "new" }), /unavailable/);
    assert.equal(await readFile(filePath, "utf8"), bad);
    if (id === "omp") {
      const outside = await put(home, "foreign.yml", "app.plan.toggle: Ctrl+P");
      await symlink(outside, join(global, "keybindings.yaml"));
      await assert.rejects(service.open({ ...user, filePath: outside, itemId: "app.plan.toggle" }), /unavailable/);
    }
  }
});
