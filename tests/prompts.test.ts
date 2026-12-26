import assert from "node:assert/strict";
import { readFile, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { splitMarkdown } from "../server/resources/forms";
import { fixture } from "./resource-fixture";

test("OMP separates replacement, append and title scopes, and never renders imports or templates", async (t) => {
  const { service, home, global, workspace, project, local, user, put } = await fixture(t, "prompts", "omp", { OMP_PROFILE: "build" });
  const base = await put(home, ".omp/agent/SYSTEM.md", "default");
  const profile = await put(global, "SYSTEM_TEMPLATE.md", "{% slot tools %}profile");
  const parent = await put(project, ".omp/SYSTEM.md", "ancestor");
  const literal = await put(workspace, ".omp/SYSTEM.md", "project");
  const template = await put(workspace, ".omp/SYSTEM_TEMPLATE.md", "{{ model }}");
  const appendix = await put(workspace, ".omp/APPEND_SYSTEM.md", "local appendix");
  const appendix2 = await put(global, "APPEND_SYSTEM.md", "inherited appendix");
  const title = await put(global, "TITLE_SYSTEM.md", "title");
  const instructions = await put(workspace, "AGENTS.md", "project context");
  const config = await put(global, "config.yml", "modelRoles: {default: example/chat}\n");
  const { files } = await service.list(local);
  for (const path of [literal, appendix, title]) assert.equal(files.find((f) => f.filePath === path)?.status, "included");
  for (const path of [profile, template, parent, appendix2]) assert.equal(files.find((f) => f.filePath === path)?.status, "inactive");
  assert.match(files.find((f) => f.filePath === profile)!.reason, /SYSTEM.md in the project takes priority/);
  assert.ok(!files.some((f) => f.filePath === base || f.filePath === instructions));
  const { revision } = await service.open({ ...local, filePath: literal });
  const marker = join(workspace, "never-run");
  const body = `{{ model }}\n@AGENTS.md !\`touch ${marker}\``;
  const input = { ...local, filePath: literal, revision, fields: { body } };
  await service.save({ ...input, content: await service.preview(input) });
  assert.equal(await readFile(literal, "utf8"), body);
  await assert.rejects(stat(marker), { code: "ENOENT" });
  for (const [path, original] of [[base, "default"], [profile, "{% slot tools %}profile"], [instructions, "project context"], [config, "modelRoles: {default: example/chat}\n"]] as const) assert.equal(await readFile(path, "utf8"), original);
  assert.equal((await service.open({ ...user, filePath: profile })).file.status, "included");
});

test("OMP ignores an empty project template, resolves model selectors and safely creates matching instructions", async (t) => {
  const { service, global, workspace, local, put } = await fixture(t, "prompts", "omp");
  const template = await put(workspace, ".omp/SYSTEM_TEMPLATE.md", " \n");
  const match = await put(global, "prompts/chat.md", "{{ model }}");
  await put(global, "config.yml", 'systemPromptTemplates: {chat: "~/.omp/agent/prompts/chat.md"}\n');
  const inherited = await put(global, "model-instructions/check.md", "---\nmodels: chat\n---\nOld");
  const list = await service.list(local);
  assert.equal(list.files.find((f) => f.filePath === template)?.status, "inactive");
  assert.equal(list.files.find((f) => f.filePath === match)?.status, "conditional");
  const { file, revision } = await service.open({ ...local, newName: "check", filePath: "" });
  const fields = { models: "**/chat\nlab/*", exclude: "lab/demo", at: "general", body: "Check the examples." };
  const input = { ...local, newName: "check", filePath: file.filePath, fields, revision };
  await assert.rejects(service.preview({ ...input, fields: { ...fields, at: "unknown" } }), /valid value/);
  await assert.rejects(service.preview({ ...input, fields: { ...fields, models: "" } }), /required/);
  const content = await service.preview(input);
  await service.save({ ...input, content });
  assert.deepEqual(splitMarkdown(await readFile(file.filePath, "utf8")).metadata, { models: ["**/chat", "lab/*"], exclude: "lab/demo", at: "general" });
  assert.equal((await service.list(local)).files.find((f) => f.filePath === inherited)?.status, "inactive");
});

test("Claude output styles use the nearest name and preserve comments, optional fields and selectors", async (t) => {
  const { service, global, workspace, managed, local, put } = await fixture(t, "prompts", "claude");
  const settings = await put(global, "settings.json", '{"outputStyle":"Brief"}');
  const user = await put(global, "output-styles/older.md", "---\nname: Brief\n---\nold");
  const org = await put(managed, ".claude/output-styles/org.md", "policy");
  const header = "---\r\nname: Brief # keep\r\nkeep-coding-instructions: true\r\nextra: keep\r\n---\r\n";
  const filePath = await put(workspace, ".claude/output-styles/project.md", header + "Short");
  const { files } = await service.list(local);
  assert.equal(files.find((f) => f.filePath === user)?.status, "inactive");
  assert.equal(files.find((f) => f.filePath === org)?.writable, false);
  assert.match(files.find((f) => f.filePath === filePath)!.reason, /Selected/);
  const { revision } = await service.open({ ...local, filePath });
  const input = { ...local, filePath, revision, fields: { body: "Short\nand clear" } };
  const content = await service.preview(input);
  await service.save({ ...input, content });
  assert.equal(await readFile(filePath, "utf8"), header + "Short\r\nand clear");
  assert.equal(await readFile(settings, "utf8"), '{"outputStyle":"Brief"}');
  await assert.rejects(service.save({ ...input, content }), /changed/);
});

test("Gemini does not assume a system file or an .env file enables a replacement", async (t) => {
  for (const value of [undefined, "false", "true", ".gemini/system.md"]) {
    const { service, workspace, put, local } = await fixture(t, "prompts", "gemini", { GEMINI_SYSTEM_MD: value });
    const env = await put(workspace, ".gemini/.env", "GEMINI_SYSTEM_MD=1\nEXAMPLE=hidden");
    const filePath = await put(workspace, ".gemini/system.md", "Use precise language.");
    const result = await service.list(local);
    assert.deepEqual(result.files.map((file) => file.filePath), [filePath]);
    assert.equal(result.files[0]!.status, value && value !== "false" ? "included" : "inactive");
    assert.doesNotMatch(JSON.stringify(result), /EXAMPLE|hidden/);
    await assert.rejects(service.open({ ...local, filePath: env }), /unavailable/);
  }
});

test("Codex resolves prompts relative to each config and rejects unregistered, redirected and private paths", async (t) => {
  const { service, global, workspace, home, put, local } = await fixture(t, "prompts", "codex");
  await put(global, "config.toml", 'model_instructions_file = "base.md"\n');
  await put(global, "review.config.toml", 'model_instructions_file = "prompts/review.md"\n');
  const profile = await put(global, "prompts/review.md", "Profile");
  const config = await put(workspace, ".codex/config.toml", 'model_instructions_file = "project.md"\n');
  const filePath = await put(workspace, ".codex/project.md", "Project");
  const request = { ...local, profileName: "review" };
  const { files } = await service.list(request);
  assert.equal(files[0]!.filePath, filePath);
  assert.equal(files[0]!.writable, true);
  assert.equal(files.find((f) => f.filePath === profile)?.status, "inactive");
  const outside = await put(home, "private.md", "Do not read");
  await symlink(outside, join(workspace, ".codex/link.md"));
  for (const name of [outside, "link.md", "../../../home/private.md", "../AGENTS.md", ".env", "sessions/private.md"]) {
    await writeFile(config, `model_instructions_file = ${JSON.stringify(name)}\n`);
    const result = await service.list(request);
    assert.ok(!result.files.some((f) => f.scope === "workspace"));
    assert.ok(result.notes.length);
    await assert.rejects(service.open({ ...request, filePath: outside }), /unavailable/);
  }
});
