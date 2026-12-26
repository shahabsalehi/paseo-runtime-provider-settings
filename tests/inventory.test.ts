import assert from "node:assert/strict";
import { readFile, stat, symlink } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fixture } from "./resource-fixture";

test("OpenCode shows inline and nested packages once, hides options, and neither loads modules nor scans unrelated plugins", async (t) => {
  const { service, global, workspace, put, local } = await fixture(t, "inventory", "opencode");
  const marker = join(workspace, "never-run");
  const path = await put(global, "plugins/direct.ts", `require('fs').writeFileSync('${marker}', 'bad')`);
  await symlink(path, join(global, "plugins/alias.ts"));
  await put(workspace, ".opencode/plugins/nested/index.ts", "throw new Error('not imported')");
  await put(workspace, ".opencode/plugins/bad/package.json", "{bad");
  await put(workspace, "plugins/excluded.ts", "throw new Error('not discovered')");
  await put(workspace, "opencode.jsonc", '{"plugins":["./.opencode/plugins/nested", "-acme.reviewer", {"package":"@lab/review", "options":{"token":"private-example"}}]}');
  const list = await service.list(local);
  assert.equal(list.files.filter((row) => row.label === "nested").length, 1);
  assert.equal(list.files.filter((row) => row.filePath === path).length, 1);
  assert.ok(list.files.some((row) => row.label === "bad" && row.reason.includes("invalid")));
  assert.ok(list.files.some((row) => row.label === "-acme.reviewer" && row.reason.includes("Disable directive")));
  assert.ok(list.files.some((row) => row.label === "@lab/review" && row.scope === "workspace"));
  assert.ok(!list.files.some((row) => row.label === "excluded"));
  const opened = await service.open({ ...local, filePath: path, itemId: path });
  assert.match(opened.content, /unverified/);
  assert.doesNotMatch(JSON.stringify({ list, opened }), /private-example|writeFileSync/);
  await assert.rejects(stat(marker), { code: "ENOENT" });
});

test("Codex resolves repo marketplace paths from its root and prefers a portable manifest without double-counting", async (t) => {
  const { service, project, workspace, put, local } = await fixture(t, "inventory", "codex");
  await put(project, ".agents/plugins/marketplace.json", JSON.stringify({ name: "repo", plugins: [
    { name: "review", source: { source: "local", path: "./packages/plugins/review" } },
    { name: "escape", source: { source: "local", path: "../private" } },
  ] }));
  await put(project, "packages/plugins/review/plugin.json", '{"name":"review"}');
  await put(project, "packages/plugins/review/.codex-plugin/plugin.json", '{"name":"legacy"}');
  await put(project, "packages/plugins/review/skills/example/SKILL.md", "Private instructions");
  await put(workspace, ".codex/config.toml", '[plugins."review@repo"]\nenabled = false\n');
  const list = await service.list(local);
  const plugin = list.files.find((row) => row.label === "review@repo")!;
  assert.equal(plugin.filePath, join(project, "packages/plugins/review/plugin.json"));
  assert.match(plugin.reason, /Disabled/);
  assert.match(plugin.details!, /skills/);
  assert.doesNotMatch(JSON.stringify(list), /legacy|escape|Private instructions/);
  assert.equal(list.files.filter((row) => row.label === "review@repo").length, 1);
});

test("Claude and Gemini inventories show disabled manifests and safe contribution names without raw package data", async (t) => {
  for (const id of ["claude", "gemini"]) {
    const { service, global, put, user } = await fixture(t, "inventory", id);
    const name = id === "claude" ? "plugins/cache/sample/review/1/.claude-plugin/plugin.json" : "extensions/review/gemini-extension.json";
    const body = '{"name":"review","mcpServers":{"docs":{"headers":{"Authorization":"hidden-credential"}}}}';
    const filePath = await put(global, name, body);
    if (id === "claude") await put(global, "settings.json", '{"enabledPlugins":{"review@sample":false}}');
    else await put(global, "extensions/extension-enablement.json", '{"review":{"overrides":["!/*"]}}');
    const list = await service.list(user);
    const entry = list.files.find((row) => row.filePath === filePath)!;
    assert.match(entry.reason, /Disabled/);
    assert.match(entry.details!, /MCP: docs/);
    const opened = await service.open({ ...user, filePath, itemId: entry.itemId });
    assert.doesNotMatch(JSON.stringify({ list, opened }), /hidden-credential|Authorization/);
    assert.equal(opened.file.writable, false);
    await assert.rejects(service.save({ ...user, filePath, itemId: entry.itemId, revision: opened.revision, content: "{}" }));
    assert.equal(await readFile(filePath, "utf8"), body);
  }
});

test("OMP separates dynamic extensions and custom tools and respects an explicit enabled id", async (t) => {
  const { service, global, workspace, put, local } = await fixture(t, "inventory", "omp", { OMP_PROFILE: "build" });
  await put(global, "config.yml", "disabledExtensions: [extension-module:one, extension-module:two]\n");
  await put(workspace, ".omp/config.yml", "enabledExtensions: [extension-module:two]\n");
  await put(global, "extensions/one.ts", "throw new Error()\n");
  await put(global, "extensions/two/index.js", "throw new Error()\n");
  await put(workspace, ".omp/tools/project/index.ts", "throw new Error()\n");
  const files = (await service.list(local)).files;
  assert.equal(files.find((f) => f.label === "one")?.status, "inactive");
  assert.equal(files.find((f) => f.label === "two")?.status, "conditional");
  assert.equal(files.find((f) => f.label === "project")?.group, "Custom tools");
  assert.ok(files.every((f) => !f.writable && f.reason.includes("unverified")));
});
