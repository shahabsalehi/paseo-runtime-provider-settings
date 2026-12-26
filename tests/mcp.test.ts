import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fixture } from "./resource-fixture";
import { MASKED_SECRET } from "../shared/contracts";

test("Claude edits one project MCP entry, not account files, with no launch or implicit approval", async (t) => {
  const { service, home, project, workspace, user, put, local } = await fixture(t, "mcp", "claude");
  const account = await put(home, ".claude.json", '{"token":"private-example"}');
  const policy = await put(workspace, ".claude/settings.local.json", '{"enabledMcpjsonServers":[]}');
  const location = { ...local, workspacePath: project };
  assert.equal((await service.list(user)).creator, undefined);
  assert.equal((await service.list(local)).creator, undefined);
  await assert.rejects(service.open({ ...user, filePath: account }), /unavailable/);
  const name = "project-tools";
  const draft = await service.open({ ...location, filePath: "", newName: name });
  const { itemId, filePath } = draft.file;
  assert.equal(filePath, join(project, ".mcp.json"));
  const target = { ...location, filePath, itemId, revision: draft.revision, newName: name };
  await assert.rejects(service.preview({ ...target, fields: { command: "example" } }), /Transport/);
  await assert.rejects(service.preview({ ...target, fields: { type: "http", url: "https://example.invalid/?access_token=secret" } }), /without credentials/);
  const marker = join(project, "must-not-run");
  const change = { ...target, fields: { type: "stdio", command: "touch", args: marker + "\na single argument", env: "TOKEN=${TOOL_TOKEN}" } };
  const content = await service.preview(change);
  assert.doesNotMatch(content, /private-example/);
  const saved = await service.save({ ...change, content });
  assert.ok(saved);
  assert.equal(saved.file.itemId, name);
  const data = JSON.parse(await readFile(filePath, "utf8"));
  assert.deepEqual(data.mcpServers[name].args, [marker, "a single argument"]);
  assert.equal(data.mcpServers[name].env.TOKEN, "${TOOL_TOKEN}");
  assert.equal(await readFile(account, "utf8"), '{"token":"private-example"}');
  assert.equal(await readFile(policy, "utf8"), '{"enabledMcpjsonServers":[]}');
  await assert.rejects(service.open({ ...location, filePath: "", newName: name }), /already exists/);
  await assert.rejects(stat(marker), { code: "ENOENT" });
});

test("OMP separates active profile and workspace, masks literals and preserves compatible imports", async (t) => {
  const { service, global, workspace, user, local, put } = await fixture(t, "mcp", "omp", { OMP_PROFILE: "build" });
  const original = JSON.stringify({ mcpServers: { docs: { type: "http", url: "https://example.invalid", headers: { Authorization: "masked-sample" } },
    unrelated: { command: "other", env: { KEY: "private-sibling" } } } });
  const path = await put(global, "mcp.json", original);
  const imported = await put(workspace, ".mcp.json", original);
  const list = await service.list(local);
  assert.match(path, /profiles.build.agent/);
  assert.ok(list.files.some((f) => f.filePath === imported && !f.writable && f.reason.includes("Imported")));
  const existing = { ...user, filePath: path, itemId: "docs" };
  const masked = await service.open(existing);
  assert.doesNotMatch(JSON.stringify({ list, masked }), /masked-sample|private-sibling/);
  assert.ok(masked.content.includes(MASKED_SECRET));
  await assert.rejects(service.open({ ...user, filePath: path }), /unavailable/);
  await assert.rejects(service.preview({ ...existing, revision: masked.revision, fields: { url: "https://other.invalid" } }), /authentication/);
  const draft = await service.open({ ...local, newName: "docs", filePath: "" });
  const input = { ...local, newName: "docs", itemId: "docs", filePath: draft.file.filePath, revision: draft.revision,
    fields: { type: "http", url: "https://example.invalid/mcp", headers: "Authorization=Bearer ${DOCS_TOKEN}" } };
  await assert.rejects(service.preview({ ...input, fields: { ...input.fields, headers: "Authorization=literal" } }), /references/);
  const content = await service.preview(input);
  await service.save({ ...input, content });
  const project = await readFile(join(workspace, ".omp/mcp.json"), "utf8");
  assert.doesNotMatch(project + content, /masked-sample|private-sibling/);
  assert.equal(JSON.parse(project).mcpServers.docs.headers.Authorization, "Bearer ${DOCS_TOKEN}");
  assert.equal(await readFile(path, "utf8"), original);
  assert.equal(await readFile(imported, "utf8"), original);
  const change = { ...existing, revision: masked.revision, fields: { headers: `Authorization=${MASKED_SECRET}\nVersion=\${VERSION}` } };
  const preview = await service.preview(change);
  assert.doesNotMatch(preview, /masked-sample|private-sibling/);
  await service.save({ ...change, content: preview });
  assert.equal(JSON.parse(await readFile(path, "utf8")).mcpServers.docs.headers.Authorization, "masked-sample");
});

test("MCP duplicate keys and stale sibling edits never overwrite a server", async (t) => {
  const { service, global, user, put } = await fixture(t, "mcp", "omp");
  const filePath = await put(global, "mcp.json", '{"mcpServers":{"a":{"command":"one"},"a":{"command":"two"}}}');
  const malformed = await service.list(user);
  assert.equal(malformed.creator, undefined);
  assert.ok(malformed.notes.some((note) => note.includes("duplicate")));
  await put(global, "mcp.json", '{"mcpServers":{"a":{"command":"one"},"b":{"command":"two"}}}');
  const target = { ...user, filePath, itemId: "a" };
  const { revision } = await service.open(target);
  const change = { ...target, revision, fields: { command: "revised" } };
  const content = await service.preview(change);
  await assert.rejects(service.save({ ...change, itemId: "b", content }), /changed on disk/);
  await put(global, "mcp.json", '{"mcpServers":{"a":{"command":"one"},"b":{"command":"three"}}}');
  await assert.rejects(service.save({ ...change, content }), /changed on disk/);
  assert.match(await readFile(filePath, "utf8"), /three/);
});
