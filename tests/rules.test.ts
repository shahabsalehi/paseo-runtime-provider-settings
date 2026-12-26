import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fixture } from "./resource-fixture";

test("Claude guidance previews path globs relative to the correct root and never treats broken conditions as unconditional", async (t) => {
  const { service, global, workspace, project, put, local } = await fixture(t, "rules", "claude");
  await put(global, "rules/docs.md", '---\npaths: "*.md"\n---\nWrite prose');
  await put(project, ".claude/rules/nested/app.md", '---\npaths: ["app/src/**/*.{ts,tsx}"]\n---\nCheck code');
  await put(workspace, ".claude/rules/bad.md", '---\npaths: ["src/[bad"]\n---\nNot global');
  await put(workspace, ".claude/rules/broken.md", '---\npaths: [missing\n---\nNot global');
  const { files } = await service.list({ ...local, examplePath: "src/index.tsx" });
  assert.match(files.find((f) => f.label === "nested/app")!.reason, /Matches app\/src\/index.tsx/);
  assert.match(files.find((f) => f.label === "docs")!.reason, /Does not match/);
  assert.match((await service.list({ ...local, examplePath: "docs/test.md" })).files.find((f) => f.label === "docs")!.reason, /Matches/);
  for (const bad of ["bad", "broken"]) {
    const entry = files.find((f) => f.label === bad)!;
    assert.equal(entry.writable, false);
    assert.match(entry.reason, /Invalid or unsupported/);
  }
  await assert.rejects(service.list({ ...local, examplePath: "../private" }), /relative/);
});

test("create unrestricted and limited Claude rules; edit patterns without changing the instructions or unknown fields", async (t) => {
  const { service, global, user, put } = await fixture(t, "rules", "claude");
  for (const newName of ["all", "limited"]) {
    const { file, revision } = await service.open({ ...user, filePath: "", newName });
    const change = { ...user, filePath: file.filePath, newName, revision, fields: { paths: newName === "all" ? "" : "src/**/*.ts", body: "Be clear." } };
    await service.save({ ...change, content: await service.preview(change) });
  }
  const { files } = await service.list({ ...user, examplePath: "docs/test.md" });
  assert.equal(files.find((f) => f.label === "all")?.status, "included");
  assert.match(files.find((f) => f.label === "limited")!.reason, /Does not match/);
  const filePath = await put(global, "rules/note.md", '---\npaths: ["src/**"]\nextra: keep # preserved\n---\nBody\n');
  const { revision } = await service.open({ ...user, filePath });
  const change = { ...user, filePath, revision, fields: { paths: "tests/**" } };
  await assert.rejects(service.preview({ ...change, fields: { paths: "[invalid" } }), /brackets/);
  await service.save({ ...change, content: await service.preview(change) });
  assert.match(await readFile(filePath, "utf8"), /tests\/\*\*[\s\S]*extra: keep # preserved\n---\nBody\n/);
});

test("OMP separates sticky, trigger and advisory guidance; nearest nonempty .omp blocks ancestor sticky rules", async (t) => {
  const { service, global, project, workspace, put, local } = await fixture(t, "rules", "omp", { OMP_PROFILE: "build" });
  const sticky = await put(global, "RULES.md", "Keep this in mind");
  const ancestor = await put(project, ".omp/RULES.md", "Not selected");
  const projectRule = await put(workspace, ".omp/RULES.md", "Shared sticky");
  await put(workspace, ".omp/rules/guard.mdc", '---\nalwaysApply: true\nglobs: ["src/**"]\ncondition: ["synthetic"]\n---\nCheck access');
  await put(global, "rules/advice.md", '---\ndescription: Check types\nglobs: ["src/**"]\n---\nCheck types');
  const { files } = await service.list({ ...local, examplePath: "src/file.ts" });
  for (const path of [sticky, projectRule]) assert.match(files.find((f) => f.filePath === path)!.reason, /Sticky guidance/);
  assert.ok(!files.some((f) => f.filePath === ancestor));
  assert.match(files.find((f) => f.label === "guard")!.reason, /Matches.*runtime trigger/);
  assert.match(files.find((f) => f.label === "advice")!.reason, /Matches.*suggestion/);
});
