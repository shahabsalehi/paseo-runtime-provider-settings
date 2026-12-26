import assert from "node:assert/strict";
import { readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fixture } from "./resource-fixture";

test("OpenCode theme names use the closest directory; only the selected leaf is changed", async (t) => {
  const { service, workspace, project, global, local, put } = await fixture(t, "themes", "opencode");
  const original = '{"base":{"text":{"base":"#204080","muted":"$hue.neutral.400"}},"dark":{"hue":{}},"untouched":1}\n';
  const personal = await put(global, "themes/marine.json", original);
  const ancestor = await put(project, ".opencode/themes/marine.json", original);
  const localFile = await put(workspace, ".opencode/themes/marine.json", original);
  const bad = await put(workspace, ".opencode/themes/broken.json", "{");
  const selection = await put(global, "cli.json", '{"theme":{"name":"marine"}}');
  const { files } = await service.list(local);
  const matches = files.filter((f) => f.label === "marine");
  assert.deepEqual(matches.map((f) => [f.filePath, f.status, f.writable]), [[localFile, "included", true], [ancestor, "inactive", false], [personal, "inactive", false]]);
  const show = (filePath: string) => service.open({ ...local, filePath, itemId: matches[0]!.itemId });
  assert.equal((await show(bad)).file.writable, false);
  assert.equal((await show(ancestor)).fields?.[0]?.value, "#204080");
  const { revision, fields } = await show(localFile);
  const input = { ...local, filePath: localFile, itemId: matches[0]!.itemId, revision, fields: { [fields![0]!.key]: "#6677aa" } };
  await assert.rejects(service.preview({ ...input, fields: { [fields![0]!.key]: "url(https://example.invalid)" } }), /hex color/);
  const content = await service.preview(input);
  await service.save({ ...input, content });
  assert.equal(await readFile(localFile, "utf8"), original.replace("#204080", "#6677aa"));
  assert.equal(await readFile(personal, "utf8"), original);
  assert.equal(await readFile(selection, "utf8"), '{"theme":{"name":"marine"}}');
});

test("OMP previews only the active profile, protects built-ins, and converts numeric palette indices without rewriting references", async (t) => {
  const { service, home, global, user, put } = await fixture(t, "themes", "omp", { OMP_PROFILE: "build" });
  const doc = '{"name":"custom","vars":{"ink":"#222222"},"colors":{"accent":196,"text":"ink"}}';
  await put(home, ".omp/agent/themes/default-only.json", doc);
  await put(global, "themes/dark-dracula.json", doc);
  const filePath = await put(global, "themes/selected.json", doc);
  const { files } = await service.list(user);
  assert.deepEqual(files.map((file) => file.label), ["dark-dracula", "selected"]);
  assert.equal(files[0]!.writable, false);
  assert.match(files[0]!.reason, /built-in/);
  const itemId = files[1]!.itemId;
  const { fields, revision } = await service.open({ ...user, filePath, itemId });
  const accent = fields!.find((f) => f.label.includes("accent"))!;
  assert.equal(accent.value, "#ff0000");
  const input = { ...user, filePath, itemId, revision, fields: { [accent.key]: "#446688" } };
  await service.save({ ...input, content: await service.preview(input) });
  assert.deepEqual(JSON.parse(await readFile(filePath, "utf8")).colors, { accent: "#446688", text: "ink" });
});

test("Gemini standalone names override XDG, fallback and inline themes without leaking other entries", async (t) => {
  const { service, home, global, user, put } = await fixture(t, "themes", "gemini");
  const lower = await put(home, ".config/gemini/theme.json", '{"name":"Sunset","text":{"primary":"#ff0000"}}');
  const selected = await put(global, "settings.json", '{"ui":{"theme":"Sunset","customThemes":{"Sunset":{}}}}');
  const original = '{\n// preserve\n"customThemes":{"mapped":{"name":"Sunset","text":{"primary":"#ffaabb"}},"Other":{"Foreground":"#332211","token":"private-credential"}}\n}\n';
  const filePath = await put(global, "theme.json", original);
  const list = await service.list(user);
  const matches = list.files.filter((f) => f.label === "Sunset");
  assert.deepEqual(matches.map((file) => [file.filePath, file.status]), [[filePath, "included"], [lower, "inactive"]]);
  assert.match(matches[0]!.reason, /inline/);
  const itemId = matches[0]!.itemId;
  const opened = await service.open({ ...user, filePath, itemId });
  assert.doesNotMatch(JSON.stringify({ list, opened }), /private-credential|332211/);
  const input = { ...user, filePath, itemId, revision: opened.revision, fields: { [opened.fields![0]!.key]: "#9aaaff" } };
  await service.save({ ...input, content: await service.preview(input) });
  assert.equal(await readFile(filePath, "utf8"), original.replace("#ffaabb", "#9aaaff"));
  assert.equal(JSON.parse(await readFile(selected, "utf8")).ui.theme, "Sunset");
  await writeFile(filePath, "invalid json");
  const fallback = await service.list(user);
  assert.equal(fallback.files[0]!.filePath, lower);
  assert.equal(fallback.files[0]!.status, "included");
  assert.match(fallback.notes.join(" "), /Cannot edit/);
});

test("Claude supports shorthand, RGB and ANSI previews, filters links and refuses stale drafts", async (t) => {
  const { service, global, user, put, home } = await fixture(t, "themes", "claude");
  const filePath = await put(global, "themes/colors.json", '{"base":"dark","overrides":{"claude":"#abc","error":"rgb(18, 52, 86)","success":"ansi:greenBright"}}');
  const outside = await put(home, "foreign.json", "{}");
  await symlink(outside, join(global, "themes/linked.json"));
  const { files } = await service.list(user);
  assert.deepEqual(files.map((f) => f.label), ["colors"]);
  const itemId = files[0]!.itemId;
  const { fields, revision } = await service.open({ ...user, filePath, itemId });
  assert.deepEqual(fields?.map((field) => field.value), ["#abc", "#123456", "#00ff00"]);
  const input = { ...user, filePath, itemId, revision, fields: { [fields![0]!.key]: "#000000" } };
  const content = await service.preview(input);
  await writeFile(filePath, "{}");
  await assert.rejects(service.save({ ...input, content }), /changed/);
  assert.equal(await readFile(filePath, "utf8"), "{}");
});

test("Codex edits only plist color text and declines malformed XML and local or network entity declarations", async (t) => {
  const { service, global, put, user } = await fixture(t, "themes", "codex");
  const header = '<?xml version="1.0" encoding="UTF-8"?>\r\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\r\n';
  const plist = '<plist version="1.0"><dict><key>name</key><string>Crème &amp; sky</string><key>settings</key><array><dict><key>settings</key><dict><!-- keep --><key>foreground</key><string>#123456</string><key>background</key><string>#112233ff</string></dict></dict></array></dict></plist>';
  const filePath = await put(global, "themes/ocean.tmTheme", header + plist);
  await put(global, "themes/github.tmTheme", header + plist);
  const { files } = await service.list(user);
  assert.equal(files.find((f) => f.label === "github")?.writable, false);
  const itemId = files.find((f) => f.filePath === filePath)!.itemId;
  const open = () => service.open({ ...user, filePath, itemId });
  const { fields, revision } = await open();
  assert.deepEqual(fields?.map((f) => f.value), ["#123456", "#112233ff"]);
  const input = { ...user, filePath, itemId, revision, fields: { [fields![1]!.key]: "#010203" } };
  await service.save({ ...input, content: await service.preview(input) });
  assert.equal(await readFile(filePath, "utf8"), header + plist.replace("#112233ff", "#010203"));
  for (const bad of ["<plist>", ...["file:///no-file", "https://example.invalid"].map((url) => `<!DOCTYPE plist [<!ENTITY ext SYSTEM "${url}">]>${plist}`)]) {
    await writeFile(filePath, bad);
    const result = await open();
    assert.equal(result.file.writable, false);
    assert.doesNotMatch(result.content, /no-file|invalid|#123456/);
  }
});
