import { chmod, constants, copyFile, link, lstat, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

export const CONFIG_CHANGED = "Configuration changed on disk. Your changes were not saved. Reload the file before editing again.";

export function revisionOf(path: string, text: string | null) {
  return createHash("sha256").update(path).update(text === null ? "\0missing" : "\0file\0").update(text ?? "").digest("hex");
}

const writes = new Map<string, Promise<void>>();

export async function serializeWrite(path: string, write: () => Promise<void>) {
  const result = (writes.get(path) ?? Promise.resolve()).then(write);
  // A failed edit rejects its caller, but must not poison the next edit.
  const tail = result.catch(() => {});
  writes.set(path, tail);
  try {
    await result;
  } finally {
    if (writes.get(path) === tail) writes.delete(path);
  }
}

function getDefaultBackupDir(env: NodeJS.ProcessEnv = process.env): string {
  const xdgCache = env.XDG_CACHE_HOME?.trim();
  const base = xdgCache && xdgCache.length > 0 ? xdgCache : join(homedir(), ".cache");
  return join(base, "paseo-provider-settings", "backups");
}

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    const s = await stat(filePath);
    return s.isFile();
  } catch {
    return false;
  }
}

export async function readConfigText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function ensureBackup(filePath: string, dir = getDefaultBackupDir()) {
  const hash = createHash("sha256").update(filePath).digest("hex").slice(0, 16);
  const name = basename(filePath).replace(/[^a-zA-Z0-9._-]/g, "_");
  const backup = join(dir, `${hash}-${name}.bak`);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const existing = await lstat(backup).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (existing) {
      if (!existing.isFile() || (process.platform !== "win32" && (existing.mode & 0o077))) {
        throw new Error("Unsafe backup file.");
      }
      return;
    }
    // Only expose a complete, private snapshot. An existing first backup is never replaced.
    const temp = `${backup}.${randomBytes(8).toString("hex")}.tmp`;
    await copyFile(filePath, temp, constants.COPYFILE_EXCL);
    try {
      await chmod(temp, 0o600);
      await link(temp, backup);
    } finally {
      await unlink(temp);
    }
  } catch {
    throw new Error(`Could not create or verify the first-write backup in ${dir}. Configuration was not saved.`);
  }
}

export async function atomicWriteText(
  filePath: string,
  content: string,
  options: { previous: string | null; backupDir?: string; mode?: number },
): Promise<void> {
  const dir = dirname(filePath);
  const { previous, backupDir, mode = 0o600 } = options;
  let targetMode = mode;
  if (previous !== null) {
    const current = await lstat(filePath);
    if (!current.isFile()) throw new Error(CONFIG_CHANGED);
    targetMode = current.mode & 0o777;
    await ensureBackup(filePath, backupDir);
  } else {
    await mkdir(dir, { recursive: true });
  }

  const temp = join(dir, `.${basename(filePath)}.${randomBytes(8).toString("hex")}.tmp`);
  try {
    await writeFile(temp, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
    await chmod(temp, targetMode);
    if (previous === null) {
      // Do not replace a file another writer created while the directory was missing.
      await link(temp, filePath).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "EEXIST") throw new Error(CONFIG_CHANGED);
        throw error;
      });
      await unlink(temp);
    } else {
      if (await readConfigText(filePath) !== previous) throw new Error(CONFIG_CHANGED);
      await rename(temp, filePath);
    }
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}
