import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { WorkspaceSummary } from "../shared/contracts";

export interface AllowedWorkspaceResolver {
  listWorkspaces(context?: PluginHandlerContext): Promise<WorkspaceSummary[]>;
  resolveWorkspace(
    workspacePath: string,
    context?: PluginHandlerContext,
  ): Promise<{ workspacePath: string; projectRootPath: string }>;
}

async function normalizeExistingDir(dirPath: string): Promise<string | null> {
  try {
    const s = await stat(dirPath);
    if (!s.isDirectory()) {
      return null;
    }
    return await realpath(dirPath);
  } catch {
    return null;
  }
}

function isSameOrSubdirectory(candidate: string, allowedRoot: string): boolean {
  const rel = relative(allowedRoot, candidate);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

export class WorkspaceGuard implements AllowedWorkspaceResolver {
  private readonly staticAllowedRoots: string[];

  constructor(options?: { staticAllowedRoots?: string[] }) {
    this.staticAllowedRoots = (options?.staticAllowedRoots ?? []).map((p) => resolve(p));
  }

  async listWorkspaces(context?: PluginHandlerContext): Promise<WorkspaceSummary[]> {
    const summaries: WorkspaceSummary[] = [];
    const seen = new Set<string>();

    if (context?.paseo) {
      try {
        const wsList = await context.paseo.workspaces.list();
        for (const ws of wsList.entries ?? []) {
          const dir =
            typeof ws.workspaceDirectory === "string" ? ws.workspaceDirectory : null;
          if (!dir || seen.has(dir)) continue;
          seen.add(dir);
          const projectRoot =
            typeof ws.projectRootPath === "string" ? ws.projectRootPath : null;
          summaries.push({
            id: ws.id,
            name: ws.title || ws.name || dir.split(/[\\/]/).pop() || ws.id,
            directory: dir,
            projectRootPath: projectRoot,
            kind: typeof ws.projectKind === "string" ? ws.projectKind : "directory",
          });
        }
      } catch {
        // Ignore if workspace listing is temporarily unavailable
      }

      try {
        const projList = await context.paseo.projects.list();
        const projects = (projList as unknown as { projects?: Array<Record<string, unknown>> })
          .projects;
        for (const proj of projects ?? []) {
          const rootPath = typeof proj.rootPath === "string" ? proj.rootPath : null;
          if (!rootPath || seen.has(rootPath)) continue;
          seen.add(rootPath);
          const id = typeof proj.id === "string" ? proj.id : rootPath;
          const displayName =
            typeof proj.displayName === "string"
              ? proj.displayName
              : rootPath.split(/[\\/]/).pop() || id;
          summaries.push({
            id: `project:${id}`,
            name: `${displayName} (Project Root)`,
            directory: rootPath,
            projectRootPath: rootPath,
            kind: "project",
          });
        }
      } catch {
        // Ignore project listing failure
      }
    }

    for (const root of this.staticAllowedRoots) {
      if (!seen.has(root)) {
        seen.add(root);
        summaries.push({
          id: `static:${root}`,
          name: root.split(/[\\/]/).pop() || root,
          directory: root,
          projectRootPath: root,
          kind: "static",
        });
      }
    }

    return summaries;
  }

  async resolveWorkspace(
    workspacePath: string,
    context?: PluginHandlerContext,
  ): Promise<{ workspacePath: string; projectRootPath: string }> {
    if (!workspacePath || !isAbsolute(workspacePath)) {
      throw new Error("Workspace path must be an absolute directory path.");
    }

    const normalizedCandidate = await normalizeExistingDir(resolve(workspacePath));
    if (!normalizedCandidate) {
      throw new Error(`Workspace directory does not exist: ${workspacePath}`);
    }

    const allowedRoots = new Set<string>();
    for (const staticRoot of this.staticAllowedRoots) {
      const real = await normalizeExistingDir(staticRoot);
      if (real) allowedRoots.add(real);
    }

    const workspaces = await this.listWorkspaces(context);
    for (const ws of workspaces) {
      const dirReal = await normalizeExistingDir(ws.directory);
      if (dirReal) allowedRoots.add(dirReal);
      if (ws.projectRootPath) {
        const projReal = await normalizeExistingDir(ws.projectRootPath);
        if (projReal) allowedRoots.add(projReal);
      }
    }

    const matchingRoots = [...allowedRoots]
      .filter((root) => isSameOrSubdirectory(normalizedCandidate, root))
      .sort((a, b) => a.length - b.length);
    if (matchingRoots[0]) {
      return { workspacePath: normalizedCandidate, projectRootPath: matchingRoots[0] };
    }

    throw new Error(
      `Access denied: "${workspacePath}" is not a registered Paseo workspace or project directory.`,
    );
  }
}
