import { access, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { platform } from "node:os";
import { delimiter, join } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { execCommand } from "@getpaseo/plugin/server";
import { normalizeRuntimeId, type ProviderSummary } from "../../shared/contracts";
import type { ProviderConfigDriver } from "./types";

async function findExecutableOnPath(
  binary: string,
  env: NodeJS.ProcessEnv = process.env,
  osPlatform: NodeJS.Platform = platform(),
): Promise<string | null> {
  const pathVar = env.PATH ?? env.Path ?? "";
  const dirs = pathVar.split(delimiter).filter(Boolean);
  const extensions = osPlatform === "win32"
    ? ["", ...(env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean)]
    : [""];
  const accessMode = osPlatform === "win32" ? constants.F_OK : constants.X_OK;
  for (const dir of dirs) {
    for (const ext of extensions) {
      const full = join(dir, `${binary}${ext}`);
      try {
        await access(full, accessMode);
        if ((await stat(full)).isFile()) return full;
      } catch {
        // Continue scanning PATH.
      }
    }
  }
  return null;
}

async function detectCliVersion(binaryPath: string): Promise<string | null> {
  try {
    const res = await execCommand(binaryPath, ["--version"], { timeout: 2000 });
    const line = (res.stdout || res.stderr || "").trim().split(/\r?\n/)[0]?.trim();
    return line && line.length <= 64 ? line : null;
  } catch {
    // Ignore version probe error
  }
  return null;
}

export class ProviderCatalogService {
  private readonly drivers = new Map<string, ProviderConfigDriver>();
  private readonly env: NodeJS.ProcessEnv;

  constructor(
    activeDrivers: readonly ProviderConfigDriver[],
    options?: { env?: NodeJS.ProcessEnv },
  ) {
    for (const d of activeDrivers) {
      this.drivers.set(d.id, d);
    }
    this.env = options?.env ?? process.env;
  }

  getDriver(providerId: string): ProviderConfigDriver {
    const normalized = normalizeRuntimeId(providerId);
    const driver = this.drivers.get(normalized);
    if (!driver) {
      throw new Error(`No active configuration driver registered for provider "${providerId}".`);
    }
    return driver;
  }

  // The composer needs availability, not file discovery or CLI version probes.
  async discover(context?: PluginHandlerContext) {
    const paseoAvailable = new Map<string, string[]>();
    if (context?.paseo) {
      try {
        const { providers } = await context.paseo.providers.listAvailable();
        for (const { provider, available } of providers) {
          if (!available) continue;
          const driverId = normalizeRuntimeId(provider);
          const ids = paseoAvailable.get(driverId);
          if (ids) ids.push(provider);
          else paseoAvailable.set(driverId, [provider]);
        }
      } catch {
        // PATH discovery still works if Paseo's provider service is unavailable.
      }
    }

    const installed = [];
    for (const driver of this.drivers.values()) {
      const binPath = await findExecutableOnPath(driver.id, this.env);
      const paseoProviderIds = paseoAvailable.get(driver.id)?.sort() ?? [];
      // OMP has no bundled schema: its editor must be able to run `omp config list`.
      if (!binPath && (driver.id === "omp" || !paseoProviderIds.length)) continue;
      installed.push({ driver, binPath, paseoProviderIds });
    }
    return installed;
  }

  async listProviders(context?: PluginHandlerContext): Promise<ProviderSummary[]> {
    const installed = await this.discover(context);
    return Promise.all(installed.map(async ({ driver, binPath, paseoProviderIds }) => {
      const global = (await driver.resolveScopeFiles({ targetId: driver.targets[0]!.id }))
        .findLast((file) => file.scope === "global");
      return {
        id: driver.id,
        label: driver.label,
        description: driver.description,
        format: driver.format,
        paseoProviderIds,
        detectedVersion: binPath ? await detectCliVersion(binPath) : null,
        globalConfigPath: global?.filePath ?? driver.getGlobalPrimaryPath(),
        workspaceConfigHint: driver.getWorkspaceConfigHint(),
        targets: [...driver.targets],
      };
    }));
  }
}
