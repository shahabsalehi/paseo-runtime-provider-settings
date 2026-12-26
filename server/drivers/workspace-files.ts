import { lstat, readlink, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

function assertInsideWorkspace(canonicalWorkspace: string, resolvedPath: string): void {
  const rel = relative(canonicalWorkspace, resolvedPath);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error("Workspace config must resolve inside the selected workspace.");
  }
}

/** Both paths are canonical directories supplied by WorkspaceGuard, never RPC paths. */
export function projectDirectories(workspace: string, root = workspace): string[] {
  assertInsideWorkspace(root, workspace);
  const directories = [workspace];
  for (let dir = workspace; relative(root, dir) !== "";) {
    dir = dirname(dir);
    directories.push(dir);
  }
  return directories.reverse();
}

export async function resolveWithAncestors(target: string, seen = new Set<string>()): Promise<string> {
  if (seen.has(target)) throw new Error("Circular config symlink.");
  seen.add(target);
  try {
    return await realpath(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  // Catch dangling symlinks whose target escapes the workspace.
  try {
    const stat = await lstat(target);
    if (stat.isSymbolicLink()) {
      const linkTarget = await readlink(target);
      const next = isAbsolute(linkTarget) ? linkTarget : resolve(dirname(target), linkTarget);
      return await resolveWithAncestors(next, seen);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const parent = dirname(target);
  if (parent === target) return target;
  const resolvedParent = await resolveWithAncestors(parent, seen);
  return join(resolvedParent, relative(parent, target));
}

export async function resolveWorkspaceConfigPath(workspace: string, candidate: string): Promise<string> {
  const canonicalWorkspace = await realpath(workspace).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return resolve(workspace);
    throw error;
  });
  const resolved = await resolveWithAncestors(candidate);
  assertInsideWorkspace(canonicalWorkspace, resolved);
  return resolved;
}
