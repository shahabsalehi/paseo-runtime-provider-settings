import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { parse as parseJsonc } from "jsonc-parser/lib/esm/main.js";
import { ProviderCatalogService } from "../server/drivers/catalog";
import { ClaudeConfigDriver } from "../server/drivers/claude";
import { CodexConfigDriver } from "../server/drivers/codex";
import { GeminiConfigDriver } from "../server/drivers/gemini";
import { OmpConfigDriver } from "../server/drivers/omp";
import { OpenCodeConfigDriver } from "../server/drivers/opencode";
import { ProviderSettingsEngine } from "../server/engine";
import { mergeScopedLayers } from "../server/provenance";
import { SchemaCacheService } from "../server/schema-cache";
import { normalizeSchemaToUiNodes } from "../server/schema-normalizer";
import { WorkspaceGuard } from "../server/workspace-guard";
import { getConfigStateRpc, getNewEntryId, getRawTextRpc, MASKED_SECRET, saveRawTextRpc, UiSchemaNodeSchema, updateSettingRpc } from "../shared/contracts";

async function createIsolatedTestEnv(ttlMs?: number) {
  const root = await mkdtemp(join(tmpdir(), "paseo-provider-settings-test-"));
  const homeDir = join(root, "home");
  const xdgConfig = join(homeDir, ".config");
  const cacheDir = join(root, "cache");
  const backupDir = join(root, "backups");
  const managedDir = join(root, "managed");
  const workspaceA = join(root, "workspace-a");
  const workspaceB = join(root, "workspace-b");
  const forbiddenDir = join(root, "forbidden-dir");

  await Promise.all([
    mkdir(xdgConfig, { recursive: true }),
    mkdir(cacheDir, { recursive: true }),
    mkdir(managedDir, { recursive: true }),
    mkdir(workspaceA, { recursive: true }),
    mkdir(workspaceB, { recursive: true }),
    mkdir(forbiddenDir, { recursive: true }),
  ]);

  const opencodeDriver = new OpenCodeConfigDriver({
    homeDir,
    env: { XDG_CONFIG_HOME: xdgConfig },
    managedDirOverride: managedDir,
  });

  const catalog = new ProviderCatalogService([
    opencodeDriver,
    new OmpConfigDriver({}, homeDir),
    new ClaudeConfigDriver({ home: homeDir, env: {}, managedDir: join(managedDir, "claude") }),
    new CodexConfigDriver({ home: homeDir, env: {}, systemFile: null }),
    new GeminiConfigDriver({
      home: homeDir, env: { GEMINI_CLI_SYSTEM_SETTINGS_PATH: join(managedDir, "gemini", "settings.json") },
    }),
  ], {
    env: { PATH: join(root, "bin") },
  });

  const schemaCache = new SchemaCacheService({
    cacheDir,
    ttlMs,
    enableNetworkFetch: false, // Prove 100% offline resilience
  });

  const workspaceGuard = new WorkspaceGuard({
    staticAllowedRoots: [workspaceA, workspaceB, homeDir],
  });

  const engine = new ProviderSettingsEngine({
    catalog,
    schemaCache,
    workspaceGuard,
    backupDir,
  });

  return {
    root,
    homeDir,
    xdgConfig,
    backupDir,
    managedDir,
    workspaceA,
    workspaceB,
    forbiddenDir,
    engine,
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

it("offers schema-defined list choices and preserves literal types through the settings RPC", () => {
  const nodes = normalizeSchemaToUiNodes({
    providerId: "opencode",
    targetId: "runtime",
    rawSchema: {
      $defs: { transport: { enum: ["webrtc", "websocket"] } },
      properties: {
        transports: { type: "array", items: { $ref: "#/$defs/transport" } },
        rules: { type: "array", default: [{ match: "demo" }] },
        policy: { oneOf: [{ const: false }, { const: 0 }, { const: "auto" }] },
      },
    },
  }).map((node) => UiSchemaNodeSchema.parse(node));
  const transports = nodes.find((node) => node.key === "transports");
  assert.equal(transports?.kind, "string_array");
  assert.deepEqual(transports?.valueSchema?.enumValues, ["webrtc", "websocket"]);
  assert.equal(nodes.find((node) => node.key === "rules")?.kind, "json");
  const policy = nodes.find((node) => node.key === "policy");
  assert.equal(policy?.kind, "enum");
  assert.deepEqual(policy?.enumValues, [false, 0, "auto"]);
});

describe("ProviderSettingsEngine & OpenCode Driver", () => {
  it("only lists executable runtimes, not leftover files or directories on PATH", async () => {
    const env = await createIsolatedTestEnv();
    const bin = join(env.root, "bin");
    const providers = async () => (await env.engine.listProvidersAndWorkspaces()).providers;
    try {
      await mkdir(join(bin, "codex"), { recursive: true });
      await mkdir(join(env.homeDir, ".gemini"));
      await writeFile(join(env.homeDir, ".gemini", "settings.json"), "{}");
      assert.deepEqual(await providers(), []);

      // Use the test process's own executable for a real, offline --version probe.
      const opencode = join(bin, "opencode");
      await symlink(process.execPath, opencode);
      const onlyOpenCode = await providers();
      assert.deepEqual(onlyOpenCode.map((p) => p.id), ["opencode"]);
      assert.equal(onlyOpenCode[0]?.detectedVersion, process.version);
      assert.deepEqual(onlyOpenCode[0]?.targets.map((t) => t.id), ["runtime", "cli"]);

      await symlink(process.execPath, join(bin, "claude"));
      assert.deepEqual((await providers()).map((p) => p.id), ["opencode", "claude"]);
      await rm(opencode);
      const onlyClaude = await providers();
      assert.deepEqual(onlyClaude.map((p) => p.id), ["claude"]);
      assert.ok(onlyClaude[0]?.targets[0]?.scopes.some((scope) => scope.id === "workspace_local" && scope.writable));
    } finally {
      await env.cleanup();
    }
  });

  it("lists available Paseo launch aliases once, without offering unavailable providers or OMP without its CLI", async () => {
    const env = await createIsolatedTestEnv();
    const context = {
      paseo: { providers: { listAvailable: async () => ({ providers: [
        { provider: "claude-code", available: true },
        { provider: "claude", available: true },
        { provider: "gemini-cli", available: false },
        { provider: "oh-my-pi", available: true },
        { provider: "unrelated", available: true },
      ] }) } },
    } as unknown as PluginHandlerContext;
    try {
      const { providers } = await env.engine.listProvidersAndWorkspaces(context);
      assert.deepEqual(providers.map((p) => [p.id, p.paseoProviderIds]), [["claude", ["claude", "claude-code"]]]);
    } finally {
      await env.cleanup();
    }
  });

  it("validates Claude Code's shared and private settings separately, and resets private values to shared", async () => {
    const env = await createIsolatedTestEnv();
    const target = { providerId: "claude", targetId: "runtime", workspacePath: env.workspaceA };
    const shared = join(env.workspaceA, ".claude", "settings.json");
    const privateFile = join(env.workspaceA, ".claude", "settings.local.json");
    try {
      await env.engine.updateSetting({ ...target, scope: "global", jsonPath: ["spinnerTipsEnabled"], value: true });
      await env.engine.updateSetting({ ...target, scope: "workspace", jsonPath: ["spinnerTipsEnabled"], value: false });
      await env.engine.updateSetting({ ...target, scope: "workspace", jsonPath: ["permissions", "allow"], value: ["Read"] });
      const sharedBefore = await readFile(shared, "utf8");

      const local = await env.engine.updateSetting({
        ...target, scope: "workspace_local", jsonPath: ["spinnerTipsEnabled"], value: true,
      });
      assert.equal(local.effectiveConfig.spinnerTipsEnabled, true);
      assert.equal(local.provenance.spinnerTipsEnabled?.sourceScope, "workspace_local");
      assert.equal(local.provenance.spinnerTipsEnabled?.inheritedFrom, "workspace");
      const sharedForm = getConfigStateRpc.output.parse(local).sharedView!;
      assert.equal(sharedForm.effectiveConfig.spinnerTipsEnabled, false);
      assert.equal(sharedForm.provenance.spinnerTipsEnabled?.sourceScope, "workspace");
      await env.engine.updateSetting({
        ...target, scope: "workspace_local", jsonPath: ["permissions", "allow"], value: ["Glob"],
      });
      const privateBefore = await readFile(privateFile, "utf8");
      await assert.rejects(env.engine.updateSetting({
        ...target, scope: "workspace_local", jsonPath: ["spinnerTipsEnabled"], value: "invalid",
      }), /Schema validation failed.*spinnerTipsEnabled/);
      assert.equal(await readFile(privateFile, "utf8"), privateBefore);
      const reset = await env.engine.deleteSetting({
        ...target, scope: "workspace_local", jsonPath: ["spinnerTipsEnabled"],
      });
      assert.equal(reset.effectiveConfig.spinnerTipsEnabled, false);
      assert.deepEqual(reset.effectiveConfig.permissions, { allow: ["Read", "Glob"] });
      assert.deepEqual(reset.sharedView?.effectiveConfig.permissions, { allow: ["Read"] });
      assert.equal(reset.sharedView?.provenance["permissions/allow"]?.mergesWorkspaceList, true);
      assert.equal(await readFile(shared, "utf8"), sharedBefore);
    } finally {
      await env.cleanup();
    }
  });

  it("selects only resolved, read-only Claude policy files and honors drop-in order", async () => {
    const env = await createIsolatedTestEnv();
    const target = { providerId: "claude", targetId: "runtime", scope: "managed" as const };
    try {
      const dir = join(env.managedDir, "claude", "managed-settings.d");
      const first = join(dir, "10-first.json");
      const last = join(dir, "20-last.json");
      await mkdir(dir, { recursive: true });
      await writeFile(last, '{"spinnerTipsEnabled":false}');
      await writeFile(first, '{"spinnerTipsEnabled":true}');
      const state = getConfigStateRpc.output.parse(await env.engine.getConfigState(target));
      assert.equal(state.effectiveConfig.spinnerTipsEnabled, false);
      assert.equal(state.provenance.spinnerTipsEnabled?.lockedByManaged, true);
      assert.deepEqual(state.scopes.filter((file) => file.exists).map((file) => file.filePath), [first, last]);
      assert.equal((await env.engine.getRawText(target)).filePath, first);
      const raw = await env.engine.getRawText(getRawTextRpc.input.parse({ ...target, filePath: last }));
      assert.equal(raw.content, '{"spinnerTipsEnabled":false}');
      assert.equal(raw.writable, false);
      await assert.rejects(env.engine.getRawText({ ...target, filePath: join(env.root, "unknown.json") }), /not supported/);
      await assert.rejects(env.engine.saveRawText({ ...target, content: "{}", revision: raw.revision }), /read-only/);
      assert.equal(await readFile(last, "utf8"), raw.content);
    } finally {
      await env.cleanup();
    }
  });

  it("rejects empty strict JSON on creation and repair, without touching missing files on reset", async () => {
    const env = await createIsolatedTestEnv();
    const target = { providerId: "claude", targetId: "runtime", scope: "workspace" as const, workspacePath: env.workspaceA };
    try {
      const initial = await env.engine.getRawText(target);
      await env.engine.deleteSetting({ ...target, jsonPath: ["spinnerTipsEnabled"] });
      await assert.rejects(env.engine.saveRawText({ ...target, content: " \t\n", revision: initial.revision }), /ValueExpected/);
      await assert.rejects(readFile(initial.filePath), { code: "ENOENT" });
      await env.engine.updateSetting({ ...target, jsonPath: ["spinnerTipsEnabled"], value: true });
      const saved = await env.engine.getRawText(target);
      await assert.rejects(env.engine.saveRawText({ ...target, content: "", revision: saved.revision }), /ValueExpected/);
      assert.equal(await readFile(saved.filePath, "utf8"), saved.content);
    } finally {
      await env.cleanup();
    }
  });

  it("keeps a home-directory workspace from overriding or resetting the same global file", async () => {
    const env = await createIsolatedTestEnv();
    const fixtures = [
      { providerId: "codex", path: ".codex/config.toml", jsonPath: ["hide_agent_reasoning"], value: true, text: "# global\nhide_agent_reasoning = false\n" },
      { providerId: "gemini", path: ".gemini/settings.json", jsonPath: ["ui", "showLineNumbers"], value: true, text: '{ "ui": { "showLineNumbers": false } }\n' },
      { providerId: "claude", path: ".claude/settings.json", jsonPath: ["permissions", "allow"], value: ["Read"], text: '{ "permissions": { "allow": ["Glob"] } }\n' },
    ];
    try {
      for (const { providerId, path, jsonPath, value, text } of fixtures) {
        const input = { providerId, targetId: "runtime", workspacePath: env.homeDir };
        const locator = { ...input, scope: "workspace" as const };
        const globalFile = join(env.homeDir, path);
        await assert.rejects(env.engine.updateSetting({ ...locator, jsonPath, value }), /shares a file/i);
        await assert.rejects(readFile(globalFile), { code: "ENOENT" });
        await mkdir(dirname(globalFile), { recursive: true });
        await writeFile(globalFile, text);
        const state = await env.engine.getConfigState(input);
        assert.equal(state.scopes.find((scope) => scope.scope === "workspace")?.writable, false);
        assert.equal(state.provenance[jsonPath.join("/")]?.sourceScope, "global");
        assert.deepEqual(state.effectiveConfig, (await env.engine.getConfigState({ providerId, targetId: "runtime" })).effectiveConfig);
        await assert.rejects(env.engine.deleteSetting({ ...locator, jsonPath }), /shares a file/i);
        await assert.rejects(env.engine.saveRawText({ ...locator, content: text, revision: "unreadable" }), /shares a file/i);
        await assert.rejects(env.engine.getRawText(locator), /shares a file/i);
        assert.equal(await readFile(globalFile, "utf8"), text);
      }
      const claude = await env.engine.getConfigState({ providerId: "claude", targetId: "runtime", workspacePath: env.homeDir });
      assert.equal(claude.scopes.find((scope) => scope.scope === "workspace_local")?.writable, true);
    } finally {
      await env.cleanup();
    }
  });

  it("writes and resets Codex TOML without rewriting the surrounding table or setting project trust", async () => {
    const env = await createIsolatedTestEnv();
    const target = { providerId: "codex", targetId: "runtime", workspacePath: env.workspaceA };
    const global = join(env.homeDir, ".codex", "config.toml");
    const directory = join(env.workspaceA, ".codex");
    const path = join(directory, "config.toml");
    const original = '# workspace preferences\nhide_agent_reasoning = false  # leave spacing\n\n[features]\nshell_snapshot = false\n';
    try {
      await mkdir(join(env.homeDir, ".codex"), { recursive: true });
      await mkdir(directory);
      await writeFile(global, "hide_agent_reasoning = false\n");
      await writeFile(path, original);
      const saved = await env.engine.updateSetting({ ...target, scope: "workspace", jsonPath: ["hide_agent_reasoning"], value: true });
      assert.equal(saved.effectiveConfig.hide_agent_reasoning, true);
      assert.equal(await readFile(path, "utf8"), original.replace("reasoning = false", "reasoning = true"));
      const reset = await env.engine.deleteSetting({ ...target, scope: "workspace", jsonPath: ["hide_agent_reasoning"] });
      assert.equal(reset.effectiveConfig.hide_agent_reasoning, false);
      assert.match(await readFile(path, "utf8"), /\[features\]\nshell_snapshot = false/);
      assert.equal(await readFile(global, "utf8"), "hide_agent_reasoning = false\n");
      assert.equal(reset.effectiveConfig.projects, undefined);
    } finally {
      await env.cleanup();
    }
  });

  it("previews named Codex files between base and project, edits one profile and rejects stale or unsafe targets", async () => {
    const env = await createIsolatedTestEnv();
    const dir = join(env.homeDir, ".codex");
    const global = join(dir, "config.toml");
    const review = join(dir, "deep-review.config.toml");
    const quick = join(dir, "quick.config.toml");
    const project = join(env.workspaceA, ".codex/config.toml");
    const base = `model = "base"\n[projects."${env.workspaceA}"]\ntrust_level = "trusted"\n[profiles.old]\nmodel = "legacy"\n`;
    const original = '# custom review\nmodel = "review"\nmodel_reasoning_effort = "high"  # keep\n';
    const other = 'model = "quick"\nmodel_reasoning_effort = "low"\n';
    const projectText = 'model = "local"\n';
    const request = { providerId: "codex", targetId: "runtime", profileName: "deep-review" };
    const scope = "profile" as const;
    try {
      await mkdir(dir);
      await mkdir(dirname(project));
      await writeFile(global, base);
      await writeFile(review, original);
      await writeFile(quick, other);
      await writeFile(project, projectText);
      await symlink(global, join(dir, "redirect.config.toml"));
      await writeFile(join(dir, "bad.name.config.toml"), "invalid");
      for (const profileName of ["", "../escape", "/file", "a.b", "bad name", "x\\y", "x\n"]) {
        await assert.rejects(env.engine.getConfigState({ ...request, profileName }));
      }
      await assert.rejects(env.engine.getConfigState({ ...request, profileName: "redirect" }), /regular/);
      const state = getConfigStateRpc.output.parse(await env.engine.getConfigState(request));
      assert.deepEqual(state.profiles, ["deep-review", "quick"]);
      assert.equal(state.effectiveConfig.model, "review");
      assert.equal(state.provenance.model?.sourceLabel, "deep-review.config.toml");
      const workspace = { ...request, workspacePath: env.workspaceA };
      for (const [profileName, effort] of [["quick", "low"], ["deep-review", "high"]]) {
        const preview = await env.engine.getConfigState({ ...workspace, profileName });
        assert.equal(preview.effectiveConfig.model, "local");
        assert.equal(preview.effectiveConfig.model_reasoning_effort, effort);
        assert.equal(preview.provenance.model?.sourceScope, "workspace");
        assert.equal(preview.provenance.model_reasoning_effort?.sourceScope, "profile");
        assert.equal(preview.scopes.find((s) => s.scope === scope)?.writable, false);
      }
      const version = state.scopes.find((file) => file.scope === scope)!.revision!;
      const field = { ...request, scope, revision: version, jsonPath: ["model"] };
      const after = await env.engine.updateSetting({ ...field, value: "edited" });
      assert.equal(await readFile(review, "utf8"), original.replace('"review"', '"edited"'));
      await assert.rejects(env.engine.deleteSetting(field), /changed on disk/);
      const reset = await env.engine.deleteSetting({ ...field, revision: after.scopes.find((file) => file.scope === scope)?.revision });
      assert.equal(reset.effectiveConfig.model, "base");
      assert.match(await readFile(review, "utf8"), /model_reasoning_effort = "high"  # keep/);
      const draft = { ...request, scope, profileName: "new_1" };
      const raw = await env.engine.getRawText(draft);
      assert.equal(raw.exists, false);
      await assert.rejects(env.engine.saveRawText({ ...draft, revision: raw.revision, content: "model = [" }), /syntax/i);
      await assert.rejects(env.engine.saveRawText({ ...draft, revision: raw.revision, content: '[projects.test]\ntrust_level = "trusted"' }), /project trust/);
      const created = await env.engine.saveRawText({ ...draft, revision: raw.revision, content: 'model = "new"' });
      assert.ok(created.profiles?.includes("new_1"));
      assert.equal(await readFile(global, "utf8"), base);
      assert.equal(await readFile(quick, "utf8"), other);
      assert.equal(await readFile(project, "utf8"), projectText);
    } finally { await env.cleanup(); }
  });

  it("keeps Codex int64 exact and literal HTTP headers private through form reads and writes", async () => {
    const env = await createIsolatedTestEnv();
    const target = { providerId: "codex", targetId: "runtime", scope: "global" as const };
    const file = join(env.homeDir, ".codex", "config.toml");
    try {
      await mkdir(dirname(file));
      const source = `model_context_window = 9007199254740993
[mcp_servers.demo]
url = "https://example.invalid"
[mcp_servers.demo.http_headers]
Cookie = "synthetic-cookie"
X-Custom-Credential = "synthetic-header"
Authorization = "synthetic-auth"
[mcp_servers.demo.env_http_headers]
Authorization = "DEMO_AUTH"
`;
      await writeFile(file, source);
      const before = getConfigStateRpc.output.parse(await env.engine.getConfigState(target));
      assert.equal(before.effectiveConfig.model_context_window, "9007199254740993");
      assert.deepEqual(before.scopes[0]?.validationErrors, []);
      assert.deepEqual((await env.engine.getRawText(target)).validationErrors, []);
      const after = updateSettingRpc.output.parse(await env.engine.updateSetting({
        ...target, jsonPath: ["hide_agent_reasoning"], value: true,
      }));
      for (const state of [before, after]) {
        assert.doesNotMatch(JSON.stringify(state), /synthetic-(cookie|header|auth)/);
        assert.equal(state.secretMaskMap["mcp_servers/demo/http_headers/Cookie"], true);
        assert.equal(state.secretMaskMap["mcp_servers/demo/http_headers/X-Custom-Credential"], true);
        assert.equal(state.effectiveConfig.model_context_window, "9007199254740993");
        assert.match(JSON.stringify(state.effectiveConfig), /DEMO_AUTH/);
      }
      const edited = await readFile(file, "utf8");
      assert.match(edited, /model_context_window = 9007199254740993/);
      assert.ok(edited.includes(source.slice(source.indexOf("[mcp_servers.demo]"))));
      await assert.rejects(env.engine.updateSetting({
        ...target, jsonPath: ["model_context_window"], value: 2 ** 53,
      }), /unsafe integer/i);
      assert.equal(await readFile(file, "utf8"), edited);
      await writeFile(file, 'model = "synthetic-broken-line\n');
      const broken = getConfigStateRpc.output.parse(await env.engine.getConfigState(target));
      assert.ok(broken.scopes[0]!.parseErrors.length > 0);
      assert.doesNotMatch(JSON.stringify(broken), /synthetic-broken-line/);
      const raw = await env.engine.getRawText(target);
      const repaired = await env.engine.saveRawText({ ...target, revision: raw.revision, content: source });
      assert.equal(repaired.effectiveConfig.model_context_window, "9007199254740993");
    } finally {
      await env.cleanup();
    }
  });

  it("rejects partial Gemini MCP replacements, even when removing the last transport or saving raw", async () => {
    const env = await createIsolatedTestEnv();
    const target = { providerId: "gemini", targetId: "runtime", scope: "workspace" as const, workspacePath: env.workspaceA };
    const path = ["mcpServers", "demo"];
    try {
      const global = { command: "node", args: ["global-only.js"] };
      await env.engine.updateSetting({ ...target, scope: "global", jsonPath: path, value: global });
      const raw = await env.engine.getRawText(target);
      await assert.rejects(env.engine.updateSetting({
        ...target, jsonPath: [...path, "timeout"], value: 3000,
      }), /transport/);
      await assert.rejects(env.engine.saveRawText({
        ...target, revision: raw.revision, content: '{"mcpServers":{"demo":{"command":"  ","timeout":3000}}}',
      }), /transport/);
      await assert.rejects(readFile(raw.filePath), { code: "ENOENT" });
      const replacement = { httpUrl: "https://example.invalid/mcp" };
      await env.engine.updateSetting({ ...target, jsonPath: path, value: replacement });
      const saved = await env.engine.updateSetting({ ...target, jsonPath: [...path, "timeout"], value: 3000 });
      assert.deepEqual(saved.effectiveConfig.mcpServers, { demo: { ...replacement, timeout: 3000 } });
      await assert.rejects(env.engine.deleteSetting({ ...target, jsonPath: [...path, "httpUrl"] }), /transport/);
      assert.doesNotMatch(await readFile(raw.filePath, "utf8"), /global-only/);
      const reset = await env.engine.deleteSetting({ ...target, jsonPath: path });
      assert.deepEqual(reset.effectiveConfig.mcpServers, { demo: global });
    } finally {
      await env.cleanup();
    }
  });

  it("matches Gemini CLI file precedence, list merges, and whole-server replacement", async () => {
    const env = await createIsolatedTestEnv();
    const target = { providerId: "gemini-cli", targetId: "runtime", workspacePath: env.workspaceA };
    const global = join(env.homeDir, ".gemini", "settings.json");
    const managed = join(env.managedDir, "gemini");
    const project = join(env.workspaceA, ".gemini", "settings.json");
    try {
      await mkdir(dirname(global));
      await mkdir(dirname(project));
      await mkdir(managed);
      await writeFile(join(managed, "system-defaults.json"), '{"ui":{"hideBanner":true},"tools":{"exclude":["system"]}}');
      await writeFile(global, '{"ui":{"showLineNumbers":false},"tools":{"exclude":["shared","global"]},"context":{"includeDirectories":["global"]},"mcpServers":{"fixture":{"command":"node","args":["global-only.js"]}}}');
      await writeFile(project, '{\n  // workspace preferences\n  "ui": {"showLineNumbers":true},\n  "tools":{"exclude":["shared","project"]},\n  "context":{"includeDirectories":["project"]},\n  "mcpServers":{"fixture":{"url":"http://127.0.0.1:8081"}}\n}');
      await writeFile(join(managed, "settings.json"), '{"ui":{"showLineNumbers":false}}');
      const state = await env.engine.getConfigState(target);
      assert.deepEqual(state.effectiveConfig.ui, { hideBanner: true, showLineNumbers: false });
      assert.deepEqual(state.effectiveConfig.tools, { exclude: ["system", "shared", "global", "project"] });
      assert.deepEqual(state.effectiveConfig.context, { includeDirectories: ["global", "project"] });
      assert.equal(state.provenance["context/includeDirectories"]?.mergesWorkspaceList, true);
      assert.equal(state.provenance["tools/exclude"]?.mergesWorkspaceList, true);
      assert.deepEqual(state.effectiveConfig.mcpServers, { fixture: { url: "http://127.0.0.1:8081" } });
      assert.equal(state.provenance["mcpServers/fixture/command"], undefined);
      assert.equal(state.provenance["ui/showLineNumbers"]?.lockedByManaged, true);
      assert.equal(state.provenance["ui/hideBanner"]?.sourceScope, "system");
      await assert.rejects(
        env.engine.updateSetting({ ...target, scope: "managed", jsonPath: ["ui", "hideBanner"], value: false }),
        /read.only/i,
      );
      await env.engine.updateSetting({ ...target, scope: "workspace", jsonPath: ["ui", "showMemoryUsage"], value: true });
      const edited = await readFile(project, "utf8");
      assert.match(edited, /\/\/ workspace preferences/);
      await assert.rejects(
        env.engine.saveRawText({
          ...target, scope: "workspace", content: '{"ui":{},}',
          revision: (await env.engine.getRawText({ ...target, scope: "workspace" })).revision,
        }),
        /syntax error/i,
      );
      assert.equal(await readFile(project, "utf8"), edited);
    } finally {
      await env.cleanup();
    }
  });

  it("preserves JSONC comments, blank lines, and trailing commas across nested updates and deletions", async () => {
    const env = await createIsolatedTestEnv();
    try {
      const opencodeGlobalDir = join(env.xdgConfig, "opencode");
      await mkdir(opencodeGlobalDir, { recursive: true });
      const globalFile = join(opencodeGlobalDir, "opencode.jsonc");

      const initialJsonc = `// Top-level header comment
{
  "$schema": "https://opencode.ai/config.json",

  // Preferred default model
  "model": "anthropic/claude-sonnet-4-5",

  /* Keep snapshots enabled for safe undo */
  "snapshots": true,
  "instructions": [
    "AGENTS.md",
  ],
}
`;
      await writeFile(globalFile, initialJsonc, "utf8");

      await env.engine.updateSetting({
        providerId: "opencode",
        targetId: "runtime",
        scope: "global",
        jsonPath: ["mcp", "servers", "context7"],
        value: {
          type: "local",
          command: ["npx", "-y", "@upstash/context7-mcp"],
        },
      });

      const afterAdd = await readFile(globalFile, "utf8");
      assert.ok(afterAdd.includes("// Top-level header comment"));
      assert.ok(afterAdd.includes("// Preferred default model"));
      assert.ok(afterAdd.includes("/* Keep snapshots enabled for safe undo */"));
      assert.ok(afterAdd.includes('"context7"'));

      // Delete the newly added key and verify original comments remain intact
      await env.engine.deleteSetting({
        providerId: "opencode",
        targetId: "runtime",
        scope: "global",
        jsonPath: ["mcp"],
      });

      const afterDelete = await readFile(globalFile, "utf8");
      assert.ok(afterDelete.includes("// Top-level header comment"));
      assert.ok(afterDelete.includes("/* Keep snapshots enabled for safe undo */"));
      assert.ok(!afterDelete.includes('"context7"'));
    } finally {
      await env.cleanup();
    }
  });

  it("inherits Global defaults in Workspace automatically, tracks overrides, resets to Global, and enforces Managed locks", async () => {
    const env = await createIsolatedTestEnv();
    try {
      // 1. Set Global defaults (creates global opencode.jsonc with $schema automatically)
      await env.engine.updateSetting({
        providerId: "opencode",
        targetId: "runtime",
        scope: "global",
        jsonPath: ["model"],
        value: "anthropic/claude-sonnet-4-5",
      });
      await env.engine.updateSetting({
        providerId: "opencode",
        targetId: "runtime",
        scope: "global",
        jsonPath: ["snapshots"],
        value: true,
      });

      // 2. Write a read-only Managed Policy locking `share` to "disabled"
      await writeFile(
        join(env.managedDir, "opencode.json"),
        JSON.stringify({ share: "disabled" }, null, 2),
        "utf8",
      );

      // 3. Check Workspace A before any workspace edits -> inherits Global automatically!
      const inheritedState = await env.engine.getConfigState({
        providerId: "opencode",
        targetId: "runtime",
        workspacePath: env.workspaceA,
      });
      assert.equal(inheritedState.effectiveConfig.model, "anthropic/claude-sonnet-4-5");
      assert.equal(inheritedState.effectiveConfig.snapshots, true);
      assert.equal(inheritedState.effectiveConfig.share, "disabled");
      assert.equal(inheritedState.provenance.model?.sourceScope, "global");
      assert.equal(inheritedState.provenance.share?.lockedByManaged, true);

      // 4. Override `model` inside Workspace A
      const overriddenState = await env.engine.updateSetting({
        providerId: "opencode",
        targetId: "runtime",
        scope: "workspace",
        workspacePath: env.workspaceA,
        jsonPath: ["model"],
        value: "openai/gpt-5",
      });
      assert.equal(overriddenState.effectiveConfig.model, "openai/gpt-5");
      assert.equal(overriddenState.provenance.model?.sourceScope, "workspace");
      assert.equal(overriddenState.provenance.model?.inheritedFrom, "global");
      assert.equal(
        overriddenState.provenance.model?.inheritedValue,
        "anthropic/claude-sonnet-4-5",
      );

      // 5. Reset `model` in Workspace A -> falls right back to Global default
      const resetState = await env.engine.deleteSetting({
        providerId: "opencode",
        targetId: "runtime",
        scope: "workspace",
        workspacePath: env.workspaceA,
        jsonPath: ["model"],
      });
      assert.equal(resetState.effectiveConfig.model, "anthropic/claude-sonnet-4-5");
      assert.equal(resetState.provenance.model?.sourceScope, "global");

      // 6. Managed scope rejects mutations
      await assert.rejects(
        () =>
          env.engine.updateSetting({
            providerId: "opencode",
            targetId: "runtime",
            scope: "managed",
            jsonPath: ["share"],
            value: "manual",
          }),
        /read-only/i,
      );
    } finally {
      await env.cleanup();
    }
  });

  it("merges direct then hidden project files; raw, form and reset affect only the selected local file", async () => {
    const env = await createIsolatedTestEnv();
    try {
      const root = env.workspaceA;
      const child = join(root, "web");
      const parent = join(root, "opencode.json");
      const direct = join(child, "opencode.jsonc");
      const hidden = join(root, ".opencode/opencode.json");
      const local = join(child, ".opencode/opencode.jsonc");
      await mkdir(dirname(local), { recursive: true });
      await mkdir(dirname(hidden));
      await writeFile(join(env.root, "opencode.json"), '{"default_agent":"outside"}');
      await writeFile(parent, '{"model":"fixture/parent","snapshots":true,"plugins":["one"]}');
      await writeFile(direct, '{"model":"fixture/child","update":"disable","plugins":["two"]}');
      await writeFile(hidden, '{"model":"fixture/hidden","share":"manual","plugins":["three"]}');
      await writeFile(local, '{"plugins":["four"]}');
      const location = { providerId: "opencode", targetId: "runtime", workspacePath: child };
      const target = { ...location, scope: "workspace" as const, filePath: direct };
      const state = getConfigStateRpc.output.parse(await env.engine.getConfigState(location));
      assert.deepEqual(state.scopes.filter((s) => s.exists).map((s) => s.filePath), [parent, direct, hidden, local]);
      assert.deepEqual(state.effectiveConfig, { model: "fixture/hidden", snapshots: true, update: "disable", share: "manual", plugins: ["one", "two", "three", "four"] });
      assert.equal(state.provenance.model?.sourceLabel, join("..", ".opencode/opencode.json"));
      assert.equal(state.provenance.update?.sourceLabel, "opencode.jsonc");
      const jsonPath = ["model"];
      await assert.rejects(env.engine.updateSetting({ ...target, filePath: undefined, jsonPath, value: "fixture/x" }), /Choose a configuration file/);
      await assert.rejects(env.engine.deleteSetting({ ...target, filePath: parent, jsonPath }), /not supported/);
      await assert.rejects(env.engine.updateSetting({ ...target, scope: "project", filePath: parent, jsonPath, value: "fixture/x" }), /read-only/);
      const before = await readFile(local, "utf8");
      await env.engine.updateSetting(updateSettingRpc.input.parse({ ...target, jsonPath, value: "fixture/new" }));
      assert.equal(JSON.parse(await readFile(direct, "utf8")).model, "fixture/new");
      const raw = await env.engine.getRawText(target);
      await assert.rejects(env.engine.saveRawText({ ...target, filePath: local, revision: raw.revision, content: "{}" }), /changed on disk/);
      await env.engine.saveRawText(saveRawTextRpc.input.parse({ ...target, revision: raw.revision, content: '{"model":"fixture/raw"}' }));
      assert.equal(JSON.parse(await readFile(direct, "utf8")).model, "fixture/raw");
      await env.engine.deleteSetting({ ...target, jsonPath });
      assert.equal(JSON.parse(await readFile(direct, "utf8")).model, undefined);
      assert.equal(await readFile(local, "utf8"), before);
      await writeFile(join(env.managedDir, "opencode.json"), '{"model":"fixture/policy"}');
      const final = await env.engine.getConfigState(location);
      assert.equal(final.effectiveConfig.model, "fixture/policy");
      assert.equal(final.provenance.model?.lockedByManaged, true);
      assert.deepEqual((await env.engine.getConfigState({ ...location, targetId: "cli" })).scopes.map((s) => s.scope), ["global"]);
      await symlink(join(env.forbiddenDir, "missing"), join(root, "opencode.jsonc"));
      await assert.rejects(env.engine.getConfigState(location), /inside the selected workspace/);
    } finally { await env.cleanup(); }
  });

  it("respects existing opencode.json in a workspace instead of creating a competing opencode.jsonc", async () => {
    const env = await createIsolatedTestEnv();
    try {
      const existingJsonPath = join(env.workspaceB, "opencode.json");
      await writeFile(existingJsonPath, '{\n  "snapshots": false\n}\n', "utf8");

      const updated = await env.engine.updateSetting({
        providerId: "opencode",
        targetId: "runtime",
        scope: "workspace",
        workspacePath: env.workspaceB,
        jsonPath: ["default_agent"],
        value: "coder",
      });

      const wsScope = updated.scopes.find((s) => s.scope === "workspace")!;
      assert.equal(wsScope.filePath, existingJsonPath);
      const raw = await readFile(existingJsonPath, "utf8");
      assert.ok(raw.includes('"default_agent": "coder"'));
    } finally {
      await env.cleanup();
    }
  });

  it("validates against Draft 2020-12 OpenCode runtime and cli.json schemas before writing to disk", async () => {
    const env = await createIsolatedTestEnv();
    try {
      // Invalid permission effect ("invalid_effect" instead of allow | ask | deny) must fail Ajv2020
      await assert.rejects(
        () =>
          env.engine.updateSetting({
            providerId: "opencode",
            targetId: "runtime",
            scope: "global",
            jsonPath: ["permissions"],
            value: [{ action: "bash", resource: "*", effect: "invalid_effect" }],
          }),
        /Schema validation failed/i,
      );

      const cliFile = join(env.xdgConfig, "opencode", "cli.json");
      await assert.rejects(
        () =>
          env.engine.updateSetting({
            providerId: "opencode",
            targetId: "cli",
            scope: "global",
            jsonPath: ["theme"],
            value: "opencode",
          }),
        /Schema validation failed.*theme/i,
      );
      await assert.rejects(() => readFile(cliFile, "utf8"), { code: "ENOENT" });

      const cliState = await env.engine.updateSetting({
        providerId: "opencode",
        targetId: "cli",
        scope: "global",
        jsonPath: ["theme", "name"],
        value: "opencode",
      });
      assert.deepEqual(cliState.effectiveConfig.theme, { name: "opencode" });
      assert.deepEqual(JSON.parse(await readFile(cliFile, "utf8")).theme, { name: "opencode" });
      assert.equal(cliState.schemaSource, "bundled_fallback");
    } finally {
      await env.cleanup();
    }
  });

  it("recovers safely from malformed JSONC without crashing and allows Raw JSONC repair", async () => {
    const env = await createIsolatedTestEnv();
    try {
      const brokenPath = join(env.workspaceA, "opencode.jsonc");
      const secret = "synthetic-secret-in-malformed-file";
      const brokenText = `{\n  "providers": {"demo":{"headers":{"Authorization":"${secret}"}}},\n  "model": \n}\n`;
      await writeFile(brokenPath, brokenText, "utf8");

      const target = { providerId: "opencode", targetId: "runtime", workspacePath: env.workspaceA };
      const state = getConfigStateRpc.output.parse(await env.engine.getConfigState(target));
      const wsScope = state.scopes.find((s) => s.scope === "workspace")!;
      assert.ok(wsScope.parseErrors.length > 0);
      assert.ok(wsScope.parseErrors[0]!.line >= 3);
      assert.ok(!JSON.stringify(state).includes(secret));
      const raw = await env.engine.getRawText({ ...target, scope: "workspace" });
      assert.equal(raw.content, brokenText);

      // Structured path mutation refuses to corrupt broken file further
      await assert.rejects(
        () =>
          env.engine.updateSetting({
            providerId: "opencode",
            targetId: "runtime",
            scope: "workspace",
            workspacePath: env.workspaceA,
            jsonPath: ["snapshots"],
            value: false,
          }),
        /Fix it in Raw JSONC view first/i,
      );

      // Raw JSONC save repairs the malformed file cleanly
      const repaired = await env.engine.saveRawText({
        revision: raw.revision,
        providerId: "opencode",
        targetId: "runtime",
        scope: "workspace",
        workspacePath: env.workspaceA,
        content: '{\n  "$schema": "https://opencode.ai/config.json",\n  "snapshots": false\n}\n',
      });
      const repairedWs = repaired.scopes.find((s) => s.scope === "workspace")!;
      assert.equal(repairedWs.parseErrors.length, 0);
      assert.equal(repaired.effectiveConfig.snapshots, false);
    } finally {
      await env.cleanup();
    }
  });

  it("redacts nested secrets on the wire without altering them on disk during unrelated edits", async () => {
    const env = await createIsolatedTestEnv();
    try {
      const globalDir = join(env.xdgConfig, "opencode");
      await mkdir(globalDir);
      const globalFile = join(globalDir, "opencode.jsonc");
      const workspaceFile = join(env.workspaceA, "opencode.jsonc");
      const globalSecret = "synthetic-global-header";
      const workspaceSecret = "synthetic-workspace-header";
      const arraySecret = "synthetic-array-key";
      const globalConfig = {
        providers: {
          demo: {
            headers: { "X-Custom-Credential": globalSecret, "X-Env": "{env:DEMO_TOKEN}" },
            body: { accounts: [{ apiKey: arraySecret }] },
          },
        },
      };
      const workspaceConfig = {
        providers: {
          demo: { headers: { "X-Custom-Credential": workspaceSecret, "X-File": "{file:./demo-token}" } },
        },
      };
      const beforeGlobal = JSON.stringify(globalConfig);
      await writeFile(globalFile, beforeGlobal);
      await writeFile(workspaceFile, JSON.stringify(workspaceConfig));
      const target = { providerId: "opencode", targetId: "runtime", workspacePath: env.workspaceA };
      const state = getConfigStateRpc.output.parse(await env.engine.getConfigState(target));
      const wire = JSON.stringify(state);
      for (const secret of [globalSecret, workspaceSecret, arraySecret]) {
        assert.ok(!wire.includes(secret));
      }
      const headerPath = "providers/demo/headers/X-Custom-Credential";
      assert.equal(state.provenance[headerPath]?.inheritedValue, MASKED_SECRET);
      assert.equal(state.secretMaskMap[headerPath], true);
      assert.equal(state.secretMaskMap["providers/demo/body/accounts/0/apiKey"], true);
      assert.ok(wire.includes("{env:DEMO_TOKEN}"));
      assert.ok(wire.includes("{file:./demo-token}"));

      const displayed = state.scopes.find((scope) => scope.scope === "workspace")!.values
        .providers as typeof workspaceConfig.providers;
      const updated = await env.engine.updateSetting({
        ...target,
        scope: "workspace",
        jsonPath: ["providers", "demo"],
        value: { ...displayed.demo, name: "Renamed provider" },
      });
      const updatedWire = JSON.stringify(updateSettingRpc.output.parse(updated));
      for (const secret of [globalSecret, workspaceSecret, arraySecret]) {
        assert.ok(!updatedWire.includes(secret));
      }
      assert.equal(JSON.parse(await readFile(workspaceFile, "utf8")).providers.demo.name, "Renamed provider");
      const raw = await env.engine.getRawText({ ...target, scope: "workspace" });
      assert.deepEqual(JSON.parse(raw.content).providers.demo.headers, workspaceConfig.providers.demo.headers);

      const effective = state.effectiveConfig.providers as typeof globalConfig.providers;
      await assert.rejects(() => env.engine.updateSetting({
        ...target,
        scope: "global",
        jsonPath: ["providers", "demo", "body", "accounts"],
        value: effective.demo.body.accounts,
      }), /edit this array in Raw JSONC/i);
      await assert.rejects(() => env.engine.updateSetting({
        ...target,
        scope: "global",
        jsonPath: ["providers", "demo", "headers", "X-Other"],
        value: MASKED_SECRET,
      }), /only be kept in their original file and field/i);
      assert.equal(await readFile(globalFile, "utf8"), beforeGlobal);
    } finally {
      await env.cleanup();
    }
  });

  it("manipulates OpenCode plugin directives in scope order without copying inherited entries", async () => {
    const env = await createIsolatedTestEnv();
    try {
      const runtime = { providerId: "opencode", targetId: "runtime" };
      const global = { ...runtime, scope: "global" as const };
      const workspace = { ...runtime, scope: "workspace" as const, workspacePath: env.workspaceA };
      const pinned = "github:fixture/reviewer#0123456789abcdef0123456789abcdef01234567";
      const orderedGlobals = [pinned, "./plugins/local"];
      const globalState = await env.engine.updateSetting({ ...global, jsonPath: ["plugins"], value: orderedGlobals });
      const globalFile = globalState.scopes[0]!.filePath;
      const globalText = await readFile(globalFile, "utf8");
      const managedFile = join(env.managedDir, "opencode.json");
      const managedText = JSON.stringify({ plugins: ["-fixture.managed"] });
      await writeFile(managedFile, managedText);
      const workspaceFile = join(env.workspaceA, "opencode.jsonc");
      await writeFile(workspaceFile, '{\n  // Keep the workspace model\n  "model": "fixture/review"\n}\n');

      const local = { package: pinned, options: { strict: true } };
      await env.engine.updateSetting({ ...workspace, jsonPath: ["plugins"], value: ["-fixture.reviewer"] });
      const added = await env.engine.updateSetting({ ...workspace, jsonPath: ["plugins", 1], value: local });
      assert.deepEqual(added.effectiveConfig.plugins, [...orderedGlobals, "-fixture.reviewer", local, "-fixture.managed"]);
      assert.equal(added.provenance.plugins?.lockedByManaged, false);
      assert.deepEqual(added.scopes.find((scope) => scope.scope === "workspace")?.values.plugins, ["-fixture.reviewer", local]);

      await env.engine.updateSetting({ ...workspace, jsonPath: ["plugins", 1, "options", "strict"], value: false });
      const changed = { package: pinned, options: { strict: false } };
      const reordered = await env.engine.updateSetting({ ...workspace, jsonPath: ["plugins"], value: [changed, "-fixture.reviewer"] });
      assert.deepEqual(reordered.effectiveConfig.plugins, [...orderedGlobals, changed, "-fixture.reviewer", "-fixture.managed"]);
      const beforeInvalid = await readFile(workspaceFile, "utf8");
      await assert.rejects(() => env.engine.updateSetting({
        ...workspace, jsonPath: ["plugins", 0], value: { options: {} },
      }), /Schema validation failed/i);
      assert.equal(await readFile(workspaceFile, "utf8"), beforeInvalid);

      const removed = await env.engine.deleteSetting({ ...workspace, jsonPath: ["plugins", 0] });
      assert.deepEqual(removed.effectiveConfig.plugins, [...orderedGlobals, "-fixture.reviewer", "-fixture.managed"]);
      const reset = await env.engine.deleteSetting({ ...workspace, jsonPath: ["plugins"] });
      assert.deepEqual(reset.effectiveConfig.plugins, [...orderedGlobals, "-fixture.managed"]);
      assert.ok((await readFile(workspaceFile, "utf8")).includes("// Keep the workspace model"));
      assert.equal(await readFile(globalFile, "utf8"), globalText);
      assert.equal(await readFile(managedFile, "utf8"), managedText);

      const cli = await env.engine.updateSetting({
        ...global, targetId: "cli", jsonPath: ["plugins"], value: ["fixture-terminal-plugin"],
      });
      assert.deepEqual(cli.effectiveConfig.plugins, ["fixture-terminal-plugin"]);
      assert.deepEqual((await env.engine.getConfigState(runtime)).effectiveConfig.plugins, [...orderedGlobals, "-fixture.managed"]);
    } finally {
      await env.cleanup();
    }
  });

  it("writes and resets representative scalars, ordered rules, named entries, and advanced options", async () => {
    const env = await createIsolatedTestEnv();
    try {
      const target = { providerId: "opencode", targetId: "runtime", scope: "global" as const };
      const changes: Array<[string[], unknown]> = [
        [["model"], "fixture/review"],
        [["permissions"], [{ action: "shell", resource: "git status", effect: "ask" }]],
        [["policies"], [{ action: "plugin.use", resource: "fixture.*", effect: "deny" }]],
        [["mcp", "servers", "review"], { type: "remote", url: "https://example.invalid/mcp", timeout: { startup: 5000 }, protocol: "auto" }],
        [["providers", "fixture"], { name: "Fixture", settings: { timeout: 5000 }, headers: { Authorization: "{env:FIXTURE_TOKEN}" } }],
        [["agents", "review"], { mode: "subagent", color: "#225588", system: "Review only." }],
        [["commands", "review"], { template: "Review this change.", agent: "review", subagent: true }],
        [["skills"], ["./skills"]],
        [["watcher", "ignore"], ["dist/**"]],
        [["formatter"], false],
        [["lsp"], false],
      ];

      for (const [jsonPath, value] of changes) {
        const updated = await env.engine.updateSetting({ ...target, jsonPath, value });
        let saved: unknown = updated.effectiveConfig;
        for (const key of jsonPath) saved = (saved as Record<string, unknown>)[key];
        assert.deepEqual(saved, value, jsonPath.join("."));
      }

      for (const [jsonPath] of changes) {
        const reset = await env.engine.deleteSetting({ ...target, jsonPath });
        let saved: unknown = reset.effectiveConfig;
        for (const key of jsonPath) saved = (saved as Record<string, unknown> | undefined)?.[key];
        assert.equal(saved, undefined, jsonPath.join("."));
      }
    } finally {
      await env.cleanup();
    }
  });

  it("rejects duplicate Add IDs without replacing MCP, provider, or agent entries", async () => {
    const env = await createIsolatedTestEnv();
    try {
      const target = { providerId: "opencode", targetId: "runtime", scope: "workspace" as const, workspacePath: env.workspaceA };
      const server = { type: "remote", url: "https://example.invalid/mcp", headers: { Authorization: "synthetic-mcp-secret" } };
      const provider = { name: "Original", headers: { Authorization: "synthetic-provider-secret" } };
      const agent = { mode: "subagent", description: "Original", request: { headers: { Authorization: "synthetic-agent-secret" } } };
      const fixture = {
        mcp: { servers: { demo: server } },
        providers: { demo: provider },
        agents: { demo: agent },
      };
      const content = `// Keep these options\n${JSON.stringify(fixture, null, 2)}\n`;
      await env.engine.saveRawText({ ...target, content, revision: (await env.engine.getRawText(target)).revision });

      const attempts = [
        { path: ["mcp", "servers"], entries: fixture.mcp.servers, value: { type: "remote", url: "https://example.invalid/other" } },
        { path: ["providers"], entries: fixture.providers, value: { name: "Replacement" } },
        { path: ["agents"], entries: fixture.agents, value: { mode: "subagent" } },
        { path: ["providers", "demo", "headers"], entries: provider.headers, value: "different-value", id: "Authorization" },
      ];

      for (const { path, entries, value, id = "demo" } of attempts) {
        const input = `  ${id}  `;
        assert.equal(getNewEntryId(input, entries), undefined);
        const duplicate = updateSettingRpc.input.parse({
          ...target, jsonPath: [...path, input.trim()], value, createOnly: true,
        });
        await assert.rejects(() => env.engine.updateSetting(duplicate), /already exists/i);
      }
      assert.equal((await env.engine.getRawText(target)).content, content);

      const id = getNewEntryId("  new-reviewer  ", fixture.agents);
      assert.equal(id, "new-reviewer");
      await env.engine.updateSetting({
        ...target, jsonPath: ["agents", id], value: { mode: "subagent" }, createOnly: true,
      });
      await env.engine.updateSetting({
        ...target, jsonPath: ["providers", "demo", "name"], value: "Edited",
      });
      const editedText = (await env.engine.getRawText(target)).content;
      assert.ok(editedText.startsWith("// Keep these options\n"));
      assert.deepEqual(parseJsonc(editedText), {
        ...fixture,
        providers: { demo: { ...provider, name: "Edited" } },
        agents: { ...fixture.agents, "new-reviewer": { mode: "subagent" } },
      });
    } finally {
      await env.cleanup();
    }
  });

  it("serializes concurrent edits to the same new and existing file, including conflicting Add operations", async () => {
    const env = await createIsolatedTestEnv();
    const target = { providerId: "opencode", targetId: "runtime", scope: "workspace" as const, workspacePath: env.workspaceA };
    try {
      await Promise.all([
        env.engine.updateSetting({ ...target, jsonPath: ["snapshots"], value: false }),
        env.engine.updateSetting({ ...target, jsonPath: ["default_agent"], value: "build" }),
      ]);
      await Promise.all([
        env.engine.updateSetting({ ...target, jsonPath: ["model"], value: "fixture/test" }),
        env.engine.deleteSetting({ ...target, jsonPath: ["snapshots"] }),
      ]);
      const add = { ...target, createOnly: true, jsonPath: ["providers", "demo"] };
      const results = await Promise.allSettled(["first", "second"].map((name) =>
        env.engine.updateSetting({ ...add, value: { name } })));
      const winner = results.findIndex((r) => r.status === "fulfilled");
      const failure = results.find((r) => r.status === "rejected");
      assert.notEqual(winner, -1);
      assert.match(failure?.reason.message, /already exists/i);
      const disk = parseJsonc((await env.engine.getRawText(target)).content);
      assert.equal(disk.providers.demo.name, ["first", "second"][winner]);
      assert.equal(disk.snapshots, undefined);
      assert.equal(disk.default_agent, "build");
      assert.equal(disk.model, "fixture/test");
    } finally {
      await env.cleanup();
    }
  });

  it("rejects stale raw revisions after creation, structured edits, external edits and competing raw saves", async () => {
    const env = await createIsolatedTestEnv();
    const target = { providerId: "opencode", targetId: "runtime", scope: "workspace" as const, workspacePath: env.workspaceA };
    const draft = { ...target, content: '{"model":"fixture/raw"}' };
    try {
      const missing = getRawTextRpc.output.parse(await env.engine.getRawText(target));
      assert.equal(saveRawTextRpc.input.safeParse(draft).success, false);
      await writeFile(missing.filePath, "");
      await assert.rejects(env.engine.saveRawText({ ...draft, revision: missing.revision }), /changed on disk/);
      const empty = await env.engine.getRawText(target);
      await env.engine.updateSetting({ ...target, jsonPath: ["snapshots"], value: false });
      await assert.rejects(env.engine.saveRawText({ ...draft, revision: empty.revision }), /changed on disk/);
      const structured = await env.engine.getRawText(target);
      assert.equal(parseJsonc(structured.content).snapshots, false);
      const external = `// outside editor\n${structured.content}`;
      await writeFile(structured.filePath, external);
      await assert.rejects(env.engine.saveRawText({ ...draft, revision: structured.revision }), /changed on disk/);
      assert.equal(await readFile(structured.filePath, "utf8"), external);
      const { revision } = await env.engine.getRawText(target);
      const models = ["fixture/one", "fixture/two"];
      const saves = await Promise.allSettled(models.map((model) =>
        env.engine.saveRawText(saveRawTextRpc.input.parse({ ...target, content: JSON.stringify({ model }), revision }))));
      const winner = saves.findIndex((r) => r.status === "fulfilled");
      assert.notEqual(winner, -1, saves.map((r) => r.status === "rejected" && r.reason.message).join("; "));
      assert.match(saves.find((r) => r.status === "rejected")?.reason.message, /changed on disk/);
      assert.deepEqual(JSON.parse(await readFile(structured.filePath, "utf8")), { model: models[winner] });
    } finally {
      await env.cleanup();
    }
  });

  it("blocks access to unregistered workspace paths", async () => {
    const env = await createIsolatedTestEnv();
    try {
      await assert.rejects(
        () =>
          env.engine.getConfigState({
            providerId: "opencode",
            targetId: "runtime",
            workspacePath: env.forbiddenDir,
          }),
        /Access denied/i,
      );
    } finally {
      await env.cleanup();
    }
  });

  it("blocks OpenCode workspace symlinks and dangling symlinks that escape the workspace", async () => {
    const env = await createIsolatedTestEnv();
    try {
      const outside = join(env.forbiddenDir, "outside.jsonc");
      await writeFile(outside, '{"snapshots":false}\n', "utf8");
      await symlink(outside, join(env.workspaceA, "opencode.jsonc"));
      await assert.rejects(
        () =>
          env.engine.getConfigState({
            providerId: "opencode",
            targetId: "runtime",
            workspacePath: env.workspaceA,
          }),
        /inside the selected workspace/i,
      );

      // Dangling symlink pointing outside the workspace must also be rejected
      await symlink(join(env.forbiddenDir, "nonexistent-dir"), join(env.workspaceB, ".opencode"));
      await assert.rejects(
        () =>
          env.engine.getConfigState({
            providerId: "opencode",
            targetId: "runtime",
            workspacePath: env.workspaceB,
          }),
        /inside the selected workspace/i,
      );
    } finally {
      await env.cleanup();
    }
  });

  it("does not write .bak files inside workspace directories and preserves existing file permissions", async () => {
    const env = await createIsolatedTestEnv();
    try {
      const wsFile = join(env.workspaceA, "opencode.jsonc");
      await writeFile(wsFile, '{\n  "snapshots": true\n}\n', "utf8");
      await chmod(wsFile, 0o644);
      const modeBefore = (await stat(wsFile)).mode & 0o777;

      await env.engine.updateSetting({
        providerId: "opencode",
        targetId: "runtime",
        scope: "workspace",
        workspacePath: env.workspaceA,
        jsonPath: ["snapshots"],
        value: false,
      });

      const entries = await readdir(env.workspaceA);
      assert.ok(!entries.some((name) => name.endsWith(".bak")), `Unexpected .bak in workspace: ${entries.join(", ")}`);
      const modeAfter = (await stat(wsFile)).mode & 0o777;
      assert.equal(modeAfter, modeBefore);
      const backups = await readdir(env.backupDir);
      assert.equal(backups.length, 1);
      const backup = join(env.backupDir, backups[0]!);
      assert.equal((await stat(backup)).mode & 0o777, 0o600);
      await env.engine.updateSetting({
        providerId: "opencode", targetId: "runtime", scope: "workspace", workspacePath: env.workspaceA,
        jsonPath: ["default_agent"], value: "build",
      });
      assert.equal(await readFile(backup, "utf8"), '{\n  "snapshots": true\n}\n');
      assert.deepEqual(await readdir(env.backupDir), backups);
    } finally {
      await env.cleanup();
    }
  });

  it("stops a write if its backup fails and preserves private and shared file modes", async () => {
    const env = await createIsolatedTestEnv();
    const target = { providerId: "claude", targetId: "runtime", workspacePath: env.workspaceA };
    try {
      for (const scope of ["global", "workspace_local", "workspace"] as const) {
        const locator = { ...target, scope };
        await env.engine.updateSetting({ ...locator, jsonPath: ["spinnerTipsEnabled"], value: true });
        const raw = await env.engine.getRawText(locator);
        assert.equal((await stat(raw.filePath)).mode & 0o777, scope === "workspace" ? 0o644 : 0o600);
      }
      const locator = { ...target, scope: "workspace" as const };
      const original = await env.engine.getRawText(locator);
      await writeFile(env.backupDir, "not a directory");
      await assert.rejects(env.engine.updateSetting({
        ...locator, jsonPath: ["spinnerTipsEnabled"], value: false,
      }), /backup.*not saved/i);
      assert.equal(await readFile(original.filePath, "utf8"), original.content);
      await rm(env.backupDir);
      await env.engine.updateSetting({ ...locator, jsonPath: ["spinnerTipsEnabled"], value: false });
      assert.equal(JSON.parse(await readFile(original.filePath, "utf8")).spinnerTipsEnabled, false);
    } finally {
      await env.cleanup();
    }
  });

  it("masks genuine credentials while keeping non-secret token/url/helper fields visible and uses format-specific messages", async () => {
    const env = await createIsolatedTestEnv();
    try {
      const claudeFile = join(env.homeDir, ".claude", "settings.json");
      await mkdir(dirname(claudeFile), { recursive: true });
      await writeFile(
        claudeFile,
        JSON.stringify({
          apiKeyHelper: "/usr/local/bin/get-key.sh",
          env: {
            ANTHROPIC_API_KEY: "test",
            MAX_THINKING_TOKENS: "8192",
            CLAUDE_CODE_API_KEY_HELPER_TTL_MS: "30000",
          },
        }),
      );
      const claudeState = await env.engine.getConfigState({ providerId: "claude", targetId: "runtime" });
      assert.equal(claudeState.effectiveConfig.apiKeyHelper, "/usr/local/bin/get-key.sh");
      const claudeEnv = claudeState.effectiveConfig.env as Record<string, string>;
      assert.equal(claudeEnv.ANTHROPIC_API_KEY, MASKED_SECRET);
      assert.equal(claudeEnv.MAX_THINKING_TOKENS, "8192");
      assert.equal(claudeEnv.CLAUDE_CODE_API_KEY_HELPER_TTL_MS, "30000");

      const codexFile = join(env.homeDir, ".codex", "config.toml");
      await mkdir(dirname(codexFile), { recursive: true });
      await writeFile(
        codexFile,
        '[mcp_servers.demo]\nurl = "https://example.invalid/mcp"\nbearer_token_env_var = "DEMO_MCP_TOKEN"\n',
      );
      const codexState = await env.engine.getConfigState({ providerId: "codex", targetId: "runtime" });
      const demoMcp = (codexState.effectiveConfig.mcp_servers as Record<string, Record<string, unknown>>).demo;
      assert.equal(demoMcp?.bearer_token_env_var, "DEMO_MCP_TOKEN");

      await assert.rejects(
        () =>
          env.engine.updateSetting({
            providerId: "codex",
            targetId: "runtime",
            scope: "global",
            jsonPath: ["model_providers", "demo", "experimental_bearer_token"],
            value: MASKED_SECRET,
          }),
        /Raw TOML/i,
      );
    } finally {
      await env.cleanup();
    }
  });

  it("handles Object.prototype key names in merged layers and groups Claude, Codex, and Gemini schemas into categories", async () => {
    const merged = mergeScopedLayers([
      { scope: "global", values: { env: { toString: "global-val", constructor: "global-ctor" } } },
      { scope: "workspace", values: { env: { toString: "ws-val", constructor: "ws-ctor" } } },
    ]);
    assert.deepEqual(merged.effectiveConfig.env, { toString: "ws-val", constructor: "ws-ctor" });
    assert.equal(merged.provenance["env/toString"]?.sourceScope, "workspace");

    const env = await createIsolatedTestEnv();
    try {
      for (const providerId of ["claude", "codex", "gemini"] as const) {
        const state = await env.engine.getConfigState({ providerId, targetId: "runtime" });
        const sections = new Set(state.schemaNodes.map((node) => node.section));
        assert.ok(sections.size > 3, `Expected multiple sections for ${providerId}, got ${Array.from(sections).join(", ")}`);
      }
    } finally {
      await env.cleanup();
    }
  });

  it("falls back to the bundled schema when a cached remote schema cannot compile", async () => {
    const env = await createIsolatedTestEnv();
    try {
      const cacheDir = join(env.root, "cache");
      await writeFile(
        join(cacheDir, "opencode_runtime.schema.json"),
        JSON.stringify({ properties: { broken: { $ref: "https://invalid.example/missing.json" } } }),
      );
      await writeFile(
        join(cacheDir, "opencode_runtime.meta.json"),
        JSON.stringify({ fetchedAt: Date.now(), url: "https://opencode.ai/config.json" }),
      );
      const target = { providerId: "opencode", targetId: "runtime", scope: "global" as const };
      const first = await env.engine.getConfigState(target);
      const saved = await env.engine.updateSetting({ ...target, jsonPath: ["snapshots"], value: true });
      const raw = await env.engine.getRawText(target);
      await assert.rejects(env.engine.saveRawText({
        ...target, revision: raw.revision, content: '{"snapshots":"invalid"}',
      }), /Schema validation failed/);
      for (const state of [first, saved, await env.engine.getConfigState(target)]) {
        assert.equal(state.schemaSource, "bundled_fallback");
        assert.equal(state.schemaNodes.find((node) => node.key === "snapshots")?.kind, "boolean");
      }
      assert.equal(parseJsonc(await readFile(raw.filePath, "utf8")).snapshots, true);
    } finally {
      await env.cleanup();
    }
  });

  it("uses the refreshed schema for both forms and validation after automatic cache expiry", async () => {
    const env = await createIsolatedTestEnv(0);
    const target = { providerId: "opencode", targetId: "runtime", scope: "global" as const };
    try {
      const schema = join(env.root, "cache", "opencode_runtime.schema.json");
      await writeFile(join(env.root, "cache", "opencode_runtime.meta.json"),
        JSON.stringify({ url: "https://opencode.ai/config.json", fetchedAt: Date.now() }));
      await writeFile(schema, JSON.stringify({ properties: { snapshots: { type: "boolean" } } }));
      await env.engine.updateSetting({ ...target, jsonPath: ["snapshots"], value: false });
      await writeFile(schema, JSON.stringify({ properties: { snapshots: { type: "string" } } }));
      const refreshed = await env.engine.getConfigState(target);
      assert.equal(refreshed.schemaNodes.find((node) => node.key === "snapshots")?.kind, "string");
      assert.equal(refreshed.scopes[0]?.validationErrors[0]?.path, "snapshots");
      assert.equal((await env.engine.getRawText(target)).validationErrors[0]?.path, "snapshots");
      await assert.rejects(env.engine.updateSetting({ ...target, jsonPath: ["snapshots"], value: true }), /must be string/);
      const fixed = await env.engine.updateSetting({ ...target, jsonPath: ["snapshots"], value: "new" });
      assert.equal(fixed.scopes[0]?.validationErrors.length, 0);
      assert.equal(fixed.effectiveConfig.snapshots, "new");
    } finally {
      await env.cleanup();
    }
  });
});
