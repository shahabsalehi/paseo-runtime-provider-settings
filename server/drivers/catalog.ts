import { access, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir, platform } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { execCommand } from "@getpaseo/plugin/server";
import { normalizeRuntimeId, type ProviderSummary } from "../../shared/contracts";
import type { ProviderConfigDriver } from "./types";

async function executableFile(path: string, osPlatform: NodeJS.Platform = platform()): Promise<boolean> {
  try {
    await access(path, osPlatform === "win32" ? constants.F_OK : constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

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
  for (const dir of dirs) {
    for (const ext of extensions) {
      const full = join(dir, `${binary}${ext}`);
      if (await executableFile(full, osPlatform)) return full;
    }
  }
  return null;
}

function expandHome(path: string, env: NodeJS.ProcessEnv): string {
  return path.replace(/^~(?=[/\\]|$)/, env.HOME ?? env.USERPROFILE ?? homedir());
}

async function findConfiguredBinary(
  commands: readonly string[],
  env: NodeJS.ProcessEnv,
  osPlatform: NodeJS.Platform,
): Promise<string | null> {
  for (const raw of commands) {
    const command = expandHome(raw.trim(), env);
    if (!command) continue;
    if (isAbsolute(command)) {
      const full = resolve(command);
      if (await executableFile(full, osPlatform)) return full;
    } else {
      const full = await findExecutableOnPath(command, env, osPlatform);
      if (full) return full;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readCommands(entry: unknown): string[] {
  if (!isRecord(entry)) return [];
  const command = entry.command;
  if (Array.isArray(command) && typeof command[0] === "string") return [command[0]];
  if (typeof command === "string") return [command];
  if (isRecord(command) && command.mode === "replace" && Array.isArray(command.argv) && typeof command.argv[0] === "string") {
    return [command.argv[0]];
  }
  return [];
}

function configuredCommands(config: unknown, providerIds: readonly string[], driverId: string): string[] {
  if (!isRecord(config)) return [];
  const agents = isRecord(config.agents) && isRecord(config.agents.providers) ? config.agents.providers : undefined;
  const tables = [config.providers, agents];
  const ids = [...new Set([driverId, ...providerIds])];
  const commands: string[] = [];
  for (const table of tables) {
    if (!isRecord(table)) continue;
    for (const id of ids) commands.push(...readCommands(table[id]));
  }
  return commands;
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
    let paseoConfig: unknown;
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
      try {
        paseoConfig = (await context.paseo.config.get()).config;
      } catch {
        // Configured launch paths are an enhancement; provider availability and PATH still work.
      }
    }

    const installed = [];
    const osPlatform = platform();
    for (const driver of this.drivers.values()) {
      const paseoProviderIds = paseoAvailable.get(driver.id)?.sort() ?? [];
      const configured = await findConfiguredBinary(
        configuredCommands(paseoConfig, paseoProviderIds, driver.id),
        this.env,
        osPlatform,
      );
      const configuredCommand = Boolean(configured);
      let binPath = configured;
      if (!binPath) {
        for (const name of driver.binaryNames ?? [driver.id]) {
          binPath = await findExecutableOnPath(name, this.env, osPlatform);
          if (binPath) break;
        }
      }
      // OMP has no bundled schema: its editor must be able to run `omp config list`.
      if (!binPath && (driver.id === "omp" || !paseoProviderIds.length)) continue;
      driver.setLaunchBinary?.(binPath);
      installed.push({ driver, binPath, paseoProviderIds, configuredCommand });
    }
    return installed;
  }

  async listProviders(context?: PluginHandlerContext): Promise<ProviderSummary[]> {
    const installed = await this.discover(context);
    return Promise.all(installed.map(async ({ driver, binPath, paseoProviderIds, configuredCommand }) => {
      const global = (await driver.resolveScopeFiles({ targetId: driver.targets[0]!.id }))
        .findLast((file) => file.scope === "global");
      return {
        id: driver.id,
        label: driver.label,
        description: driver.description,
        format: driver.format,
        paseoProviderIds,
        // Configured commands may be arbitrary wrappers. Inspect their executable path; never launch them for a version probe.
        detectedVersion: binPath && !configuredCommand ? await detectCliVersion(binPath) : null,
        globalConfigPath: global?.filePath ?? driver.getGlobalPrimaryPath(),
        workspaceConfigHint: driver.getWorkspaceConfigHint(),
        targets: [...driver.targets],
      };
    }));
  }
}
