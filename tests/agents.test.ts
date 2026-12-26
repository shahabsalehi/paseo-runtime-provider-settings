import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { TomlCodec } from "../server/codecs/toml";
import { openCodeAgents } from "../server/resources/agents";
import { fixture } from "./resource-fixture";

test("OpenCode agent list and default selector use relative paths and explicit names for inline matches", async (t) => {
  const { service, workspace, project, global, local, put } = await fixture(t, "agents", "opencode");
  await put(project, ".opencode/agents/team/reviewer.md", "---\nmode: subagent\n---\nCheck code");
  const filePath = await put(workspace, ".opencode/agents/team/other.md", "---\nname: qa\ncustom: keep # preserved\n---\nFirst line\nSecond line\n");
  const inline = await put(workspace, "opencode.jsonc", '{"agents":{"team/reviewer":{"mode":"all"},"qa":{"mode":"subagent"}}}');
  const { files } = await service.list(local);
  assert.deepEqual(files.map((file) => file.label), ["qa", "team/reviewer"]);
  assert.ok(files.every((file) => file.reason.includes(`agents.${file.label}`)));
  assert.deepEqual((await openCodeAgents(global, workspace, project)).map((file) => file.name), ["team/reviewer", "qa"]);
  const { revision } = await service.open({ ...local, filePath });
  const change = { ...local, filePath, revision, fields: { description: "Review a patch" } };
  await assert.rejects(service.preview({ ...change, fields: { model: "not-a-model" } }), /provider\/model/);
  const content = await service.preview(change);
  await service.save({ ...change, content });
  assert.match(await readFile(filePath, "utf8"), /custom: keep # preserved[\s\S]*First line\nSecond line\n$/);
  assert.equal(await readFile(inline, "utf8"), '{"agents":{"team/reviewer":{"mode":"all"},"qa":{"mode":"subagent"}}}');
});

test("Codex requires all three agent fields, preserves TOML notes and restricts only supported capabilities", async (t) => {
  const { service, workspace, global, local, put } = await fixture(t, "agents", "codex");
  const original = '# preserve\nname = "review"\ndescription = "Check code"\ndeveloper_instructions = """Check code\ncarefully"""\n';
  const user = await put(global, "agents/review.toml", original);
  const filePath = await put(workspace, ".codex/agents/review.toml", original);
  const broken = await put(workspace, ".codex/agents/bad.toml", 'name = "review"\n');
  const { files } = await service.list(local);
  assert.equal(files.find((f) => f.filePath === broken)?.writable, false);
  assert.equal(files.find((f) => f.filePath === user)?.status, "inactive");
  const { revision, fields } = await service.open({ ...local, filePath });
  assert.ok(!fields?.some((f) => ["sandbox_mode", "approval_policy", "model_provider", "mcp_servers"].includes(f.key)));
  const target = { ...local, filePath, revision };
  for (const key of ["name", "description", "developer_instructions"]) {
    await assert.rejects(service.preview({ ...target, fields: { [key]: " " } }), /required/);
  }
  await assert.rejects(service.save({ ...target, filePath: broken, content: original }), /read-only/);
  const change = { ...target, fields: { "features.shell_tool": "Disabled", model: "gpt-5.1", sandbox_mode: "not-a-real-mode" } };
  const content = await service.preview(change);
  assert.match(content, /# preserve/);
  assert.doesNotMatch(content, /sandbox_mode/);
  await service.save({ ...change, content });
  const parsed = new TomlCodec().parse(await readFile(filePath, "utf8"));
  assert.equal(parsed.data.developer_instructions, "Check code\ncarefully");
  assert.deepEqual(parsed.data.features, { shell_tool: false });
  assert.equal(await readFile(user, "utf8"), original);
});

test("Gemini remote/extension sources stay read-only; malformed Markdown cannot replace a valid agent", async (t) => {
  const { service, global, local, workspace, put } = await fixture(t, "agents", "gemini");
  await put(global, "extensions/example/gemini-extension.json", "{}");
  const pkg = await put(global, "extensions/example/agents/demo.md", "---\nname: demo\ndescription: Check\n---\nText");
  const remote = await put(workspace, ".gemini/agents/remote.md", "---\nkind: remote\nname: service\nagent_card_url: https://example.invalid/agent\n---\n");
  const bad = await put(workspace, ".gemini/agents/broken.md", "---\nname: [bad\n---\n");
  const { files } = await service.list(local);
  for (const path of [pkg, remote, bad]) assert.equal(files.find((f) => f.filePath === path)?.writable, false);
  assert.match(files.find((f) => f.filePath === remote)!.reason, /not connected/);
});

for (const provider of ["claude", "gemini", "omp"]) test(`${provider}: create a specialist with a prompt and a restricted tool list`, async (t) => {
  const { service, global, user } = await fixture(t, "agents", provider, { OMP_PROFILE: "build" });
  const target = { ...user, newName: "reader", filePath: "" };
  const { revision, file } = await service.open(target);
  assert.ok(file.filePath.startsWith(global));
  const change = { ...target, filePath: file.filePath, revision, fields: { description: "Review the changes", tools: "read, grep", body: "Check the code.\nReport failures." } };
  const content = await service.preview(change);
  await service.save({ ...change, content });
  assert.match(await readFile(file.filePath, "utf8"), /tools:\n  - read\n  - grep\n---\nCheck the code.\nReport failures./);
});
