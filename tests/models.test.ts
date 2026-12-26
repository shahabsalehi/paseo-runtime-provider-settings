import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { fixture } from "./resource-fixture";

const original = `# kept across edits
providers:
  lab:
    baseUrl: https://example.invalid/v1
    api: openai-completions
    apiKey: private-sample
    headers:
      Authorization: private-header
    models:
      - id: existing # keep this model
        cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}
`;

test("OMP qualified IDs edit the named profile's models.yaml, not roles, accounts or default definitions", async (t) => {
  const { service, home, global, user, local, put } = await fixture(t, "models", "omp", { OMP_PROFILE: "build", PI_CODING_AGENT_DIR: "~/other" });
  const filePath = await put(global, "models.yaml", original);
  assert.equal(global, join(home, ".omp/profiles/build/agent"));
  const other = await put(home, ".omp/agent/models.yml", "providers: {}\n");
  const roles = await put(global, "config.yml", "modelRoles:\n  default: lab/existing\n");
  const account = await put(global, "auth.json", '{"token":"private-credential"}');
  const listed = await service.list(user);
  assert.deepEqual(listed.files.map((row) => row.itemId), ["lab", "lab/existing"]);
  assert.ok((await service.list(local)).files.every((row) => !row.writable));
  const provider = await service.open({ ...user, filePath, itemId: "lab" });
  assert.doesNotMatch(JSON.stringify({ provider, listed }), /private-(sample|credential|header)/);
  await assert.rejects(service.preview({ ...user, filePath, itemId: "lab", revision: provider.revision, fields: { baseUrl: "https://different.invalid" } }), /hidden credentials/);
  const newName = "lab/department/small";
  const draft = await service.open({ ...user, newName, filePath: "" });
  const target = { ...user, newName, filePath, itemId: newName, revision: draft.revision };
  await assert.rejects(service.preview({ ...target, fields: { contextWindow: "0" } }), /positive/);
  await assert.rejects(service.preview({ ...target, fields: { contextWindow: "4096", maxContextWindow: "2000" } }), /smaller/);
  const edit = { ...target, fields: { name: "Department model", contextWindow: "32000", maxTokens: "8192", reasoning: "Yes" } };
  const content = await service.preview(edit);
  const saved = await service.save({ ...edit, content });
  assert.doesNotMatch(JSON.stringify({ saved, content }), /private-|Authorization/);
  const text = await readFile(filePath, "utf8");
  assert.match(text, /# kept across edits/);
  assert.match(text, /# keep this model/);
  const data = parse(original);
  data.providers.lab.models.push({ id: "department/small", name: "Department model", contextWindow: 32000, maxTokens: 8192, reasoning: true });
  assert.deepEqual(parse(text), data);
  assert.equal(await readFile(account, "utf8"), '{"token":"private-credential"}');
  assert.equal(await readFile(roles, "utf8"), "modelRoles:\n  default: lab/existing\n");
  assert.equal(await readFile(other, "utf8"), "providers: {}\n");
  await assert.rejects(stat(join(global, "models.yml")), { code: "ENOENT" });
  await assert.rejects(service.open({ ...user, newName, filePath: "" }), /already exists/);
});

test("OMP creates a provider with a model in the custom default directory, storing a variable name, not a credential", async (t) => {
  const { service, global, home, user, put } = await fixture(t, "models", "omp", { PI_CODING_AGENT_DIR: "~/custom" });
  assert.equal(global, join(home, "custom"));
  const legacy = await put(global, "models.json", '{"providers":{}}');
  assert.equal((await service.list(user)).creator, undefined);
  await assert.rejects(stat(join(global, "models.yml")), { code: "ENOENT" });
  await put(global, "models.yml", "# New catalog\n");
  await put(global, "models.yaml", original);
  const newName = "edge/assistant";
  const draft = await service.open({ ...user, newName, filePath: "" });
  const target = { ...user, newName, filePath: draft.file.filePath, itemId: newName, revision: draft.revision };
  assert.equal(target.filePath, join(global, "models.yml"));
  const fields = { baseUrl: "https://example.invalid/v1", api: "openai-completions", apiKey: "EDGE_API_KEY" };
  await assert.rejects(service.preview({ ...target, fields: { ...fields, apiKey: "not-a-variable" } }), /environment variable/);
  const saved = await service.save({ ...target, fields, content: await service.preview({ ...target, fields }) });
  assert.ok(saved);
  assert.equal(saved.file.label, newName);
  assert.deepEqual(parse(await readFile(target.filePath, "utf8")).providers.edge, { ...fields, auth: "apiKey", models: [{ id: "assistant" }] });
  assert.equal(await readFile(legacy, "utf8"), '{"providers":{}}');
});

test("OMP rejects ambiguous definitions and malformed model lists", async (t) => {
  const { service, global, put, user } = await fixture(t, "models", "omp");
  for (const models of ["[{id: alpha}, {id: alpha}]", "{}", "[{name: missing-id}]", "[invalid"]) {
    await put(global, "models.yml", `providers:\n  lab:\n    models: ${models}\n`);
    const result = await service.list(user);
    assert.equal(result.creator, undefined);
    assert.ok(result.notes.some((note) => note.includes("Cannot edit")));
  }
});
