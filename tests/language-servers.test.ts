import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { fixture } from "./resource-fixture";

test("OMP shows top-level winners across profile, .omp and root without merging settings children", async (t) => {
  const { service, global, workspace, put, local } = await fixture(t, "lsp", "omp", { OMP_PROFILE: "build" });
  const marker = join(workspace, "never-run");
  const profile = JSON.stringify({ servers: { sample: { command: "touch", args: [marker], fileTypes: [".note"], rootMarkers: [".git"], settings: { lower: 1 } } } });
  const userPath = await put(global, "lsp.json", profile);
  const yaml = "# project\nsample:\n  languageId: notes\n  settings: {intermediate: 1}\n";
  const yamlPath = await put(workspace, ".omp/lsp.yaml", yaml);
  await put(workspace, ".lsp.json", '{"sample":{"settings":{"hiddenVariant":1}}}');
  const filePath = await put(workspace, "lsp.json", '{"idleTimeoutMs":1200,"sample":{"settings":{"winning":true}}}');
  const list = await service.list(local);
  const first = list.files[0]!;
  assert.equal(first.filePath, filePath);
  assert.match(first.details!, /settings: \{"winning":true\} · Project root\/lsp.json/);
  assert.doesNotMatch(first.details!, /lower|intermediate|hiddenVariant/);
  assert.match(first.details!, /languageId: "notes" · .omp\/lsp.yaml/);
  assert.match(first.details!, /command: "touch" · Profile\/lsp.json/);
  assert.equal(list.files.find((row) => row.filePath === userPath)?.writable, false);
  assert.match(list.files.find((row) => row.filePath === yamlPath)!.reason, /Overridden: settings/);
  const target = { ...local, filePath, itemId: "sample" };
  const { revision, fields } = await service.open(target);
  assert.equal(fields!.find((item) => item.key === "command")!.value, "");
  const change = { ...target, revision, fields: { args: "--config\na file with spaces", settings: '{"replacement":true}' } };
  await assert.rejects(service.preview({ ...change, fields: { settings: "[]" } }), /Invalid JSON/);
  const content = await service.preview(change);
  assert.doesNotMatch(content, /touch|never-run/);
  const saved = await service.save({ ...change, content });
  assert.ok(saved);
  assert.match(saved.file.details!, /replacement/);
  assert.deepEqual(JSON.parse(await readFile(filePath, "utf8")), { idleTimeoutMs: 1200, sample: { args: ["--config", "a file with spaces"], settings: { replacement: true } } });
  assert.equal(await readFile(yamlPath, "utf8"), yaml);
  assert.equal(await readFile(userPath, "utf8"), profile);
  await assert.rejects(stat(marker), { code: "ENOENT" });
});

test("disabling project LSP sources ignores both kinds of workspace override, including requests to reenable them", async (t) => {
  const { service, global, workspace, put, local } = await fixture(t, "lsp", "omp");
  await put(global, "config.yml", "lsp:\n  projectConfig: false\n");
  await put(workspace, ".omp/config.yml", "lsp:\n  projectConfig: true\n");
  await put(workspace, ".omp/lsp.yml", "one: {args: [project]}\n");
  const filePath = await put(workspace, "lsp.json", '{"one":{"disabled":false}}');
  const list = await service.list(local);
  assert.equal(list.creator, undefined);
  assert.ok(list.notes.some((note) => note.includes("disables project")));
  await assert.rejects(service.open({ ...local, filePath, itemId: "one" }), /unavailable/);
});

test("editing one YAML entry preserves comments, private sibling settings and unknown options", async (t) => {
  const { service, global, put, user } = await fixture(t, "lsp", "omp");
  const filePath = await put(global, ".lsp.yaml", "# keep\nservers:\n  demo: {watchFiles: true, disabled: true}\n  other: {settings: {apiKey: private-example}}\n");
  const list = await service.list(user);
  assert.doesNotMatch(JSON.stringify(list), /private-example/);
  const target = { ...user, filePath, itemId: "demo" };
  const { revision } = await service.open(target);
  const change = { ...target, revision, fields: { disabled: "Enabled" } };
  await service.save({ ...change, content: await service.preview(change) });
  const yaml = await readFile(filePath, "utf8");
  assert.match(yaml, /# keep/);
  assert.deepEqual(parse(yaml).servers, { demo: { watchFiles: true, disabled: false }, other: { settings: { apiKey: "private-example" } } });
  const draft = await service.open({ ...user, filePath: "", newName: "another" });
  await assert.rejects(service.preview({ ...user, filePath: draft.file.filePath, newName: "another", itemId: "another", revision: draft.revision,
    fields: { command: "tool", fileTypes: ".ts" } }), /Project markers/);
});
