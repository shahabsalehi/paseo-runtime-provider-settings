import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { ProviderCatalogService } from "../server/drivers/catalog";
import { AntigravityConfigDriver } from "../server/drivers/antigravity";
import { ClaudeConfigDriver } from "../server/drivers/claude";
import { CodexConfigDriver } from "../server/drivers/codex";
import { GeminiConfigDriver } from "../server/drivers/gemini";
import { OmpConfigDriver } from "../server/drivers/omp";
import { OpenCodeConfigDriver } from "../server/drivers/opencode";
import { PiConfigDriver } from "../server/drivers/pi";
import { ResourceService } from "../server/resources/service";
import { WorkspaceGuard } from "../server/workspace-guard";
import type { ResourceKind } from "../shared/resources";

export async function fixture(t: TestContext, kind: ResourceKind, providerId: string, overrides: NodeJS.ProcessEnv = {}) {
  const root = await mkdtemp(join(tmpdir(), "settings-files-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const home = join(root, "home");
  const managed = join(root, "managed");
  const project = join(root, "project");
  const workspace = join(project, "app");
  const backupDir = join(root, "backups");
  const env = { PATH: join(root, "bin"), XDG_CONFIG_HOME: join(home, ".config"),
    GEMINI_CLI_SYSTEM_SETTINGS_PATH: join(managed, "gemini/settings.json"), ...overrides };
  for (const dir of [home, managed, workspace, join(project, ".git"), env.PATH]) await mkdir(dir, { recursive: true });
  await symlink(process.execPath, join(env.PATH, providerId === "antigravity" ? "agy" : providerId));
  const catalog = new ProviderCatalogService([
    new OpenCodeConfigDriver({ homeDir: home, env, managedDirOverride: managed }), new OmpConfigDriver(env, home),
    new PiConfigDriver({ home, env }), new AntigravityConfigDriver({ home, env }),
    new ClaudeConfigDriver({ home, env, managedDir: managed }), new CodexConfigDriver({ home, env, systemFile: join(managed, "codex/config.toml") }),
    new GeminiConfigDriver({ home, env }),
  ], { env });
  const global = dirname(catalog.getDriver(providerId).getGlobalPrimaryPath());
  const workspaceGuard = new WorkspaceGuard({ staticAllowedRoots: [project] });
  const service = new ResourceService({ home, env, catalog, workspaceGuard, backupDir });
  async function put(dir: string, name: string, text: string) {
    const path = join(dir, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
    return path;
  }
  const user = { providerId, kind };
  const local = { ...user, workspacePath: workspace };
  return { home, global, managed, project, workspace, backupDir, service, put, user, local };
}
