import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { it } from "node:test";
import { atomicWriteText } from "../server/atomic-fs";
import { ProviderCatalogService } from "../server/drivers/catalog";
import { CodexConfigDriver } from "../server/drivers/codex";
import { OpenCodeConfigDriver } from "../server/drivers/opencode";
import { OmpConfigDriver } from "../server/drivers/omp";
import { ProviderSettingsEngine } from "../server/engine";
import { SchemaCacheService } from "../server/schema-cache";
import { WorkspaceGuard } from "../server/workspace-guard";

it("resolves alternate global files and workspace YAML without treating config files as installations", async () => {
  const root = await mkdtemp(join(tmpdir(), "driver-paths-"));
  try {
    const opencode = new OpenCodeConfigDriver({ homeDir: root, env: {}, managedDirOverride: join(root, "managed") });
    const omp = new OmpConfigDriver({}, root);
    const openPath = join(root, ".config/opencode/opencode.json");
    const ompPath = join(root, ".omp/agent/config.yaml");
    const workspace = join(root, "workspace");
    await mkdir(dirname(openPath), { recursive: true });
    await mkdir(dirname(ompPath), { recursive: true });
    await mkdir(join(workspace, ".omp"), { recursive: true });
    await writeFile(openPath, "{}");
    await writeFile(ompPath, "{}");
    const alternate = join(workspace, ".omp/config.yaml");
    await writeFile(alternate, "theme: dark\n");
    const list = await new ProviderCatalogService([opencode, omp], { env: { PATH: "" } }).listProviders();
    assert.deepEqual(list, []);
    assert.equal((await opencode.resolveScopeFiles({ targetId: "runtime" }))[0]?.filePath, openPath);
    assert.equal((await omp.resolveScopeFiles({}))[0]?.filePath, ompPath);
    assert.equal((await omp.resolveScopeFiles({ workspacePath: workspace })).at(-1)?.filePath, alternate);
    const primary = join(workspace, ".omp/config.yml");
    await writeFile(primary, "theme: light\n");
    assert.equal((await omp.resolveScopeFiles({ workspacePath: workspace })).at(-1)?.filePath, primary);
    await mkdir(join(workspace, ".opencode"));
    const rootJson = join(workspace, "opencode.json");
    await writeFile(rootJson, "{}");
    await writeFile(join(workspace, ".opencode/opencode.jsonc"), "{}");
    const openScope = () => opencode.resolveScopeFiles({ targetId: "runtime", workspacePath: workspace });
    assert.equal((await openScope()).find((s) => s.scope === "workspace")?.filePath, rootJson);
    const rootJsonc = join(workspace, "opencode.jsonc");
    await writeFile(rootJsonc, "{}");
    assert.deepEqual((await openScope()).filter((s) => s.scope === "workspace").map((s) => s.filePath),
      [rootJson, rootJsonc, join(workspace, ".opencode/opencode.jsonc")]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("preserves OpenCode global symlinks for both targets, including dangling links", async () => {
  const root = await mkdtemp(join(tmpdir(), "driver-paths-"));
  try {
    const dir = join(root, ".config/opencode");
    await mkdir(dir, { recursive: true });
    const driver = new OpenCodeConfigDriver({ homeDir: root, env: {}, managedDirOverride: join(root, "managed") });
    for (const [targetId, name, target, initial] of [
      ["runtime", "opencode.json", "runtime.json", "{}"],
      ["runtime", "opencode.jsonc", "missing/runtime.json", null],
      ["cli", "cli.json", "tui.json", "{}"],
      ["cli", "cli.jsonc", "missing/cli.json", null],
    ] as const) {
      const link = join(dir, name);
      const destination = join(root, target);
      if (initial !== null) await writeFile(destination, initial);
      await symlink(destination, link);
      const scope = (await driver.resolveScopeFiles({ targetId }))[0]!;
      assert.equal(scope.filePath, destination);
      assert.equal(scope.exists, initial !== null);
      await atomicWriteText(scope.filePath, '{"theme":"synthetic"}', { previous: initial, backupDir: join(root, "backups") });
      assert.equal((await lstat(link)).isSymbolicLink(), true);
      assert.equal(await readFile(link, "utf8"), '{"theme":"synthetic"}');
      await rm(link);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("inherits only authorized Codex project layers and resets the editable child", async () => {
  const root = await mkdtemp(join(tmpdir(), "driver-paths-"));
  try {
    const home = join(root, "home");
    const project = join(root, "project");
    const middle = join(project, "middle");
    const child = join(middle, "child");
    for (const dir of [home, project, middle, child]) await mkdir(join(dir, ".codex"), { recursive: true });
    await mkdir(join(project, ".git"));
    await writeFile(join(home, ".codex/config.toml"), "hide_agent_reasoning = false\n");
    await writeFile(join(project, ".codex/config.toml"), "hide_agent_reasoning = true\n");
    await writeFile(join(middle, ".codex/config.toml"), "hide_agent_reasoning = false\n");
    const driver = new CodexConfigDriver({ home, env: {}, systemFile: null });
    const guard = new WorkspaceGuard({ staticAllowedRoots: [project] });
    assert.deepEqual(await guard.resolveWorkspace(child), { workspacePath: child, projectRootPath: project });
    const scopes = await driver.resolveScopeFiles({ workspacePath: child, projectRootPath: project });
    assert.deepEqual(scopes.map((s) => s.scope), ["global", "project", "project", "workspace"]);
    assert.deepEqual(scopes.slice(1, 3).map((s) => s.filePath), [join(project, ".codex/config.toml"), join(middle, ".codex/config.toml")]);
    assert.ok(scopes.slice(1, 3).every((s) => !s.writable));
    const engine = new ProviderSettingsEngine({
      catalog: new ProviderCatalogService([driver], { env: { PATH: "" } }),
      schemaCache: new SchemaCacheService({ cacheDir: join(root, "cache"), enableNetworkFetch: false }),
      workspaceGuard: guard,
      backupDir: join(root, "backups"),
    });
    const locator = { providerId: "codex", targetId: "runtime", workspacePath: child, scope: "workspace" as const, jsonPath: ["hide_agent_reasoning"] };
    assert.equal((await engine.getConfigState(locator)).effectiveConfig.hide_agent_reasoning, false);
    assert.equal((await engine.updateSetting({ ...locator, value: true })).effectiveConfig.hide_agent_reasoning, true);
    assert.equal((await engine.deleteSetting(locator)).effectiveConfig.hide_agent_reasoning, false);
    assert.equal(await readFile(join(middle, ".codex/config.toml"), "utf8"), "hide_agent_reasoning = false\n");
    await mkdir(join(middle, ".git"));
    assert.deepEqual((await driver.resolveScopeFiles({ workspacePath: child, projectRootPath: project })).filter((s) => s.scope === "project").map((s) => s.filePath), [join(middle, ".codex/config.toml")]);
    const restricted = new WorkspaceGuard({ staticAllowedRoots: [child] });
    assert.equal((await restricted.resolveWorkspace(child)).projectRootPath, child);
    assert.deepEqual((await driver.resolveScopeFiles({ workspacePath: child, projectRootPath: child })).map((s) => s.scope), ["global", "workspace"]);
    await rm(join(middle, ".codex/config.toml"));
    await symlink(join(home, ".codex/config.toml"), join(middle, ".codex/config.toml"));
    await assert.rejects(driver.resolveScopeFiles({ workspacePath: child, projectRootPath: project }), /inside the selected workspace/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
