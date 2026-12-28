import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  deleteSettingRpc,
  getConfigStateRpc,
  getPaseoLaunchPolicyRpc,
  getRawTextRpc,
  listProvidersRpc,
  listRuntimeActionsRpc,
  refreshSchemasRpc,
  saveRawTextRpc,
  updateSettingRpc,
} from "./shared/contracts";
import { ProviderCatalogService } from "./server/drivers/catalog";
import { AntigravityConfigDriver } from "./server/drivers/antigravity";
import { ClaudeConfigDriver } from "./server/drivers/claude";
import { CodexConfigDriver } from "./server/drivers/codex";
import { GeminiConfigDriver } from "./server/drivers/gemini";
import { OmpConfigDriver } from "./server/drivers/omp";
import { OpenCodeConfigDriver } from "./server/drivers/opencode";
import { PiConfigDriver } from "./server/drivers/pi";
import { ProviderSettingsEngine } from "./server/engine";
import { SchemaCacheService } from "./server/schema-cache";
import { WorkspaceGuard } from "./server/workspace-guard";
import { ResourceService } from "./server/resources/service";
import { listResourcesRpc, openResourceRpc, previewResourceRpc, saveResourceRpc } from "./shared/resources";

type PaseoProviderPolicy = {
  paseoTools?: { enabled?: boolean; disabledTools?: string[] };
  options?: unknown;
};
type PaseoRuntimeConfig = {
  providers?: Record<string, PaseoProviderPolicy>;
  agents?: { providers?: Record<string, PaseoProviderPolicy> };
  tools?: { enabled?: boolean };
  mcp?: { enabled?: boolean; injectIntoAgents?: boolean };
};

export default function contribute(server: PluginServerContext) {
  const catalog = new ProviderCatalogService([
    new OpenCodeConfigDriver(),
    new OmpConfigDriver(),
    new PiConfigDriver(),
    new AntigravityConfigDriver(),
    new ClaudeConfigDriver(),
    new CodexConfigDriver(),
    new GeminiConfigDriver(),
  ]);
  const schemaCache = new SchemaCacheService();
  const workspaceGuard = new WorkspaceGuard();
  const engine = new ProviderSettingsEngine({
    catalog,
    schemaCache,
    workspaceGuard,
  });

  const resources = new ResourceService({ catalog, workspaceGuard });
  server.handle(listResourcesRpc, (input, context) => resources.list(input, context));
  server.handle(openResourceRpc, (input, context) => resources.open(input, context));
  server.handle(previewResourceRpc, (input, context) => resources.preview(input, context));
  server.handle(saveResourceRpc, (input, context) => resources.save(input, context));
  server.handle(listRuntimeActionsRpc, async (_input, context) =>
    (await catalog.discover(context)).map(({ driver }) => ({ id: driver.id, label: driver.label })),
  );
  server.handle(listProvidersRpc, (_input, context) => engine.listProvidersAndWorkspaces(context));
  server.handle(getPaseoLaunchPolicyRpc, async ({ paseoProviderId }, { paseo }) => {
    const { config: rawConfig } = await paseo.config.get();
    const config = rawConfig as PaseoRuntimeConfig;
    const provider = config.providers?.[paseoProviderId] ?? config.agents?.providers?.[paseoProviderId];
    const enabled = config.tools?.enabled ?? (config.mcp?.enabled !== false && config.mcp?.injectIntoAgents !== false);
    const policy = provider?.paseoTools;
    const tools = !enabled ? "host-off" : policy?.enabled === false ? "provider-off"
      : policy?.disabledTools?.length ? "limited" : "automatic";
    const options = provider?.options;
    return { tools, hasProviderOptions: Boolean(options && typeof options === "object" && Object.keys(options).length) } as const;
  });
  server.handle(getConfigStateRpc, (input, context) => engine.getConfigState(input, context));
  server.handle(updateSettingRpc, (input, context) => engine.updateSetting(input, context));
  server.handle(deleteSettingRpc, (input, context) => engine.deleteSetting(input, context));
  server.handle(getRawTextRpc, (input, context) => engine.getRawText(input, context));
  server.handle(saveRawTextRpc, (input, context) => engine.saveRawText(input, context));
  server.handle(refreshSchemasRpc, (input, context) =>
    engine.getConfigState(
      {
        ...input,
        targetId: input.targetId ?? "runtime",
        forceSchemaRefresh: true,
      },
      context,
    ),
  );

  return () => {};
}
