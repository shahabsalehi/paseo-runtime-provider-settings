import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { test } from "node:test";
import { AntigravityConfigDriver } from "../server/drivers/antigravity";
import { ProviderCatalogService } from "../server/drivers/catalog";
import { OmpConfigDriver } from "../server/drivers/omp";
import { PiConfigDriver } from "../server/drivers/pi";
import { SchemaValidator } from "../server/schema-validator";
import { fixture } from "./resource-fixture";

test("Pi and Antigravity drivers resolve native targets and offline schemas", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "runtime-drivers-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const pi = new PiConfigDriver({ home: root, env: { HOME: root } });
  const antigravity = new AntigravityConfigDriver({ home: root, env: { HOME: root } });

  assert.deepEqual(pi.targets.map(({ id }) => id), ["runtime", "mcp", "models"]);
  assert.equal(pi.getBundledSchema("runtime").$id, "https://pi.dev/schemas/settings.schema.json");
  assert.deepEqual((await pi.resolveScopeFiles({ targetId: "mcp", workspacePath: workspace })).map(({ filePath }) => filePath), [
    join(root, ".pi/agent/mcp.json"), join(workspace, ".pi/mcp.json"),
  ]);
  const customPi = new PiConfigDriver({ home: root, env: { HOME: root, PI_CODING_AGENT_DIR: "~/pi-home" } });
  assert.equal(customPi.getGlobalPrimaryPath(), join(root, "pi-home/settings.json"));

  assert.deepEqual(antigravity.targets.map(({ id }) => id), ["runtime", "mcp"]);
  assert.equal(antigravity.getBundledSchema("mcp").$id, "urn:paseo:antigravity:mcp-config");
  assert.deepEqual((await antigravity.resolveScopeFiles({ targetId: "mcp", workspacePath: workspace })).map(({ filePath }) => filePath), [
    join(root, ".gemini/config/mcp_config.json"), join(workspace, ".agents/mcp_config.json"),
  ]);
  assert.deepEqual((await pi.resolveScopeFiles({ targetId: "runtime", workspacePath: workspace })).map(({ filePath }) => filePath), [
    join(root, ".pi/agent/settings.json"), join(workspace, ".pi/settings.json"),
  ]);
  assert.deepEqual((await pi.resolveScopeFiles({ targetId: "models", workspacePath: workspace })).map(({ filePath }) => filePath), [
    join(root, ".pi/agent/models.json"),
  ]);
  assert.deepEqual((await antigravity.resolveScopeFiles({ targetId: "runtime" })).map(({ filePath }) => filePath), [
    join(root, ".gemini/antigravity-cli/settings.json"),
  ]);
});

test("Pi and Antigravity offline schemas compile and validate native configuration", () => {
  const validator = new SchemaValidator();
  const pi = new PiConfigDriver();
  const antigravity = new AntigravityConfigDriver();
  const piSettings = validator.compile(pi.getBundledSchema("runtime"));
  const piMcp = validator.compile(pi.getBundledSchema("mcp"));
  const piModels = validator.compile(pi.getBundledSchema("models"));
  const antigravitySettings = validator.compile(antigravity.getBundledSchema("runtime"));
  const antigravityMcp = validator.compile(antigravity.getBundledSchema("mcp"));

  assert.ok(piSettings);
  assert.deepEqual(piSettings({ defaultModel: "fixture-model" }), []);
  assert.ok(piSettings({ defaultModel: 42 }).length > 0);
  assert.ok(piMcp);
  assert.deepEqual(piMcp({ mcpServers: { fixture: { type: "stdio", command: "node", args: [], enabled: false } } }), []);
  assert.ok(piMcp({ mcpServers: { fixture: { type: "stdio", command: "node", enabled: "no" } } }).length > 0);
  assert.ok(piModels);
  assert.deepEqual(piModels({ providers: {} }), []);
  assert.ok(piModels({}).length > 0);
  assert.ok(antigravitySettings);
  assert.deepEqual(antigravitySettings({ altScreenMode: "always" }), []);
  assert.ok(antigravitySettings({ altScreenMode: "sometimes" }).length > 0);
  assert.ok(antigravityMcp);
  assert.deepEqual(antigravityMcp({ mcpServers: { fixture: { type: "http", serverUrl: "https://example.invalid/mcp" } } }), []);
  assert.ok(antigravityMcp({ mcpServers: { fixture: { type: "http", serverUrl: "https://example.invalid/mcp", command: "node" } } }).length > 0);
});

test("Paseo provider availability and configured daemon commands work without PATH installations", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "runtime-detection-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bin = join(home, "bin");
  await mkdir(bin);
  const piBinary = join(bin, "pi");
  const antigravityBinary = join(bin, "agy");
  const ompBinary = join(bin, "omp");
  await symlink(process.execPath, piBinary);
  await symlink(process.execPath, antigravityBinary);
  await writeFile(ompBinary, `#!/bin/sh
if [ "$3" = "--json" ]; then
  printf '%s\\n' '{"theme":{"type":"string","description":"Fixture theme","value":"dark"}}'
else
  printf '  theme = "dark"\\n'
fi
`);
  await chmod(ompBinary, 0o755);

  let config: unknown = {};
  let available: { provider: string; available: boolean }[] = [
    { provider: "pi", available: true }, { provider: "antigravity", available: false },
  ];
  const context = {
    paseo: {
      providers: { listAvailable: async () => ({ providers: available }) },
      config: { get: async () => ({ config }) },
    },
  } as unknown as PluginHandlerContext;
  const omp = new OmpConfigDriver({ HOME: home, PATH: "" }, home);
  const catalog = new ProviderCatalogService([
    new PiConfigDriver({ home, env: { HOME: home } }),
    new AntigravityConfigDriver({ home, env: { HOME: home } }),
    omp,
  ], { env: { HOME: home, PATH: "" } });

  let providers = await catalog.listProviders(context);
  assert.deepEqual(providers.map(({ id }) => id), ["pi"]);
  assert.equal(providers[0]?.detectedVersion, null);

  available = [];
  config = {
    providers: { omp: { command: [ompBinary] } },
    agents: {
      providers: {
        pi: { command: [piBinary] },
        antigravity: { command: [antigravityBinary, "acp"] },
      },
    },
  };
  providers = await catalog.listProviders(context);
  assert.deepEqual(providers.map(({ id }) => id).sort(), ["antigravity", "omp", "pi"]);
  assert.ok(providers.every(({ detectedVersion }) => detectedVersion === null));
  assert.deepEqual(providers.find(({ id }) => id === "antigravity")?.paseoProviderIds, []);
  const ompSchema = await omp.getBundledSchema("runtime");
  const ompProperties = ompSchema.properties as Record<string, { type?: unknown }>;
  assert.deepEqual(ompProperties.theme?.type, ["string", "null"]);
});

test("Pi resources expose trusted project prompts, MCP overrides, themes, and shortcut edits", async (t) => {
  const { service, home, workspace, put } = await fixture(t, "instructions", "pi");
  const system = await put(home, ".pi/agent/SYSTEM.md", "Global Pi instructions.\n");
  const append = await put(workspace, ".pi/APPEND_SYSTEM.md", "Project additions.\n");
  const prompt = await put(workspace, ".pi/prompts/review.md", "---\ndescription: Review a change\nargument-hint: '[focus]'\n---\nReview $ARGUMENTS.\n");
  const mcp = await put(workspace, ".pi/mcp.json", JSON.stringify({ mcpServers: { "user-server": { enabled: false } } }));
  const keys = await put(home, ".pi/agent/keybindings.json", JSON.stringify({ "app.session.new": "ctrl+n" }));
  const theme = await put(home, ".pi/agent/themes/custom.json", JSON.stringify({ name: "custom", vars: { accent: "#224466" } }));

  const instructions = await service.list({ providerId: "pi", workspacePath: workspace, kind: "instructions" });
  assert.ok(instructions.files.some(({ filePath }) => filePath === system));
  assert.ok(instructions.files.some(({ filePath }) => filePath === append));
  const commands = await service.list({ providerId: "pi", workspacePath: workspace, kind: "commands" });
  const command = commands.files.find(({ filePath }) => filePath === prompt);
  assert.equal(command?.label, "/review");
  const openedCommand = await service.open({ providerId: "pi", workspacePath: workspace, kind: "commands", filePath: prompt });
  assert.ok(openedCommand.fields?.some(({ key }) => key === "argument-hint"));
  assert.ok(openedCommand.fields?.some(({ key }) => key === "body"));

  const mcpList = await service.list({ providerId: "pi", workspacePath: workspace, kind: "mcp" });
  const override = mcpList.files.find((file) => file.filePath === mcp && file.itemId === "user-server");
  assert.ok(override?.writable);
  const openedOverride = await service.open({ providerId: "pi", workspacePath: workspace, kind: "mcp", filePath: mcp, itemId: "user-server" });
  const overrideChange = { providerId: "pi", workspacePath: workspace, kind: "mcp" as const, filePath: mcp,
    itemId: "user-server", revision: openedOverride.revision, fields: { enabled: "Yes" } };
  const nextOverride = await service.preview(overrideChange);
  await service.save({ ...overrideChange, content: nextOverride });
  assert.equal(JSON.parse(await readFile(mcp, "utf8")).mcpServers["user-server"].enabled, true);

  const shortcutList = await service.list({ providerId: "pi", kind: "shortcuts" });
  const shortcut = shortcutList.files.find((file) => file.filePath === keys && file.itemId === "app.session.new");
  assert.ok(shortcut?.writable);
  const openedShortcut = await service.open({ providerId: "pi", kind: "shortcuts", filePath: keys, itemId: "app.session.new" });
  const shortcutChange = { providerId: "pi", kind: "shortcuts" as const, filePath: keys, itemId: "app.session.new",
    revision: openedShortcut.revision, fields: { mode: "Assign", keys: "Ctrl+Shift+N" } };
  const nextKeys = await service.preview(shortcutChange);
  await service.save({ ...shortcutChange, content: nextKeys });
  assert.equal(JSON.parse(await readFile(keys, "utf8"))["app.session.new"], "Ctrl+Shift+N");

  const themes = await service.list({ providerId: "pi", kind: "themes" });
  const palette = themes.files.find((file) => file.filePath === theme);
  assert.ok(palette);
  const openedTheme = await service.open({ providerId: "pi", kind: "themes", filePath: theme, itemId: palette.itemId });
  assert.ok(openedTheme.fields?.some(({ label }) => label === "vars · accent"));
});

test("Antigravity resources preview rules, agents, MCP, instructions and disabled hooks without running scripts", async (t) => {
  const { service, home, workspace, put } = await fixture(t, "instructions", "antigravity");
  const instructions = await put(home, ".gemini/GEMINI.md", "Global guidance.\n");
  const projectInstructions = await put(workspace, ".agents/AGENTS.md", "Project guidance.\n");
  const skill = await put(workspace, ".agents/skills/review/SKILL.md",
    "---\nname: review\ndescription: Review code changes\n---\nInspect the diff.\n");
  const agent = await put(workspace, ".agents/agents/reviewer.md",
    "---\nname: reviewer\ndescription: Review code changes\ntools: [read]\n---\nReview the change.\n");
  const rule = await put(workspace, ".agents/rules/review.md",
    "---\ntrigger: glob\ndescription: Review TypeScript changes\nglobs:\n  - src/**/*.ts\n---\nCheck correctness.\n");
  const mcp = await put(workspace, ".agents/mcp_config.json", JSON.stringify({ mcpServers: {
    docs: { type: "http", serverUrl: "https://example.invalid/mcp", timeoutSeconds: 20 },
  } }));
  const hook = await put(workspace, ".agents/hooks.json", JSON.stringify({
    quality: { enabled: false, PreToolUse: [{ matcher: "Write", hooks: [{ command: "node scripts/check.js", timeout: 15 }] }] },
  }));
  await put(workspace, ".agents/scripts/check.js", "throw new Error('must not execute');\n");
  const marker = join(workspace, "hook-ran");
  const theme = await put(home, ".gemini/antigravity-cli/themes/custom.json",
    JSON.stringify({ name: "custom", colors: { accent: "#224466" }, code: { foreground: "#ffffff" } }));

  const instructionList = await service.list({ providerId: "antigravity", workspacePath: workspace, kind: "instructions" });
  assert.ok(instructionList.files.some(({ filePath }) => filePath === instructions));
  assert.ok(instructionList.files.some(({ filePath }) => filePath === projectInstructions));
  assert.ok((await service.list({ providerId: "antigravity", workspacePath: workspace, kind: "skills" })).files.some(({ filePath }) => filePath === skill));
  assert.ok((await service.list({ providerId: "antigravity", workspacePath: workspace, kind: "agents" })).files.some(({ filePath }) => filePath === agent));

  const rules = await service.list({ providerId: "antigravity", workspacePath: workspace, kind: "rules" });
  const ruleFile = rules.files.find(({ filePath }) => filePath === rule);
  assert.equal(ruleFile?.status, "conditional");
  const openedRule = await service.open({ providerId: "antigravity", workspacePath: workspace, kind: "rules", filePath: rule });
  assert.ok(openedRule.fields?.some(({ key }) => key === "trigger"));

  const mcpList = await service.list({ providerId: "antigravity", workspacePath: workspace, kind: "mcp" });
  const server = mcpList.files.find((file) => file.filePath === mcp && file.itemId === "docs");
  assert.ok(server?.writable);
  const openedMcp = await service.open({ providerId: "antigravity", workspacePath: workspace, kind: "mcp", filePath: mcp, itemId: "docs" });
  assert.equal(openedMcp.fields?.find(({ key }) => key === "timeoutSeconds")?.value, "20");
  const mcpChange = { providerId: "antigravity", workspacePath: workspace, kind: "mcp" as const, filePath: mcp, itemId: "docs",
    revision: openedMcp.revision, fields: { timeoutSeconds: "30" } };
  const nextMcp = await service.preview(mcpChange);
  await service.save({ ...mcpChange, content: nextMcp });
  assert.equal(JSON.parse(await readFile(mcp, "utf8")).mcpServers.docs.timeoutSeconds, 30);

  const hooks = await service.list({ providerId: "antigravity", workspacePath: workspace, kind: "hooks" });
  const handler = hooks.files.find((file) => file.filePath === hook && file.itemId?.includes("PreToolUse"));
  assert.equal(handler?.status, "inactive");
  assert.ok(handler?.writable);
  const openedHook = await service.open({ providerId: "antigravity", workspacePath: workspace, kind: "hooks", filePath: hook, itemId: handler!.itemId });
  const hookChange = { providerId: "antigravity", workspacePath: workspace, kind: "hooks" as const, filePath: hook,
    itemId: handler!.itemId, revision: openedHook.revision, fields: { action: "node scripts/check.js", timeout: "20" } };
  const nextHook = await service.preview(hookChange);
  await service.save({ ...hookChange, content: nextHook });
  assert.equal(JSON.parse(await readFile(hook, "utf8")).quality.PreToolUse[0].hooks[0].timeout, 20);
  await assert.rejects(stat(marker), { code: "ENOENT" });

  const themes = await service.list({ providerId: "antigravity", kind: "themes" });
  const palette = themes.files.find((file) => file.filePath === theme);
  assert.ok(palette);
  const openedTheme = await service.open({ providerId: "antigravity", kind: "themes", filePath: theme, itemId: palette.itemId });
  assert.ok(openedTheme.fields?.some(({ label }) => label === "colors · accent"));
  assert.ok(openedTheme.fields?.some(({ label }) => label === "code · foreground"));
});