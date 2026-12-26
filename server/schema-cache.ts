import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

interface CachedSchemaMeta {
  etag?: string;
  fetchedAt: number;
  url: string;
}

export interface LoadedSchema {
  schema: Record<string, unknown>;
  source: "remote_cache" | "bundled_fallback";
}

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 3500;

export function getDefaultCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  const xdgCache = env.XDG_CACHE_HOME?.trim();
  const base = xdgCache && xdgCache.length > 0 ? xdgCache : join(homedir(), ".cache");
  return join(base, "paseo-provider-settings", "schemas");
}

export class SchemaCacheService {
  private readonly cacheDir: string;
  private readonly ttlMs: number;
  private readonly enableNetworkFetch: boolean;
  private readonly memoryCache = new Map<string, { loaded: LoadedSchema; expiresAt: number }>();

  constructor(options?: {
    cacheDir?: string;
    ttlMs?: number;
    enableNetworkFetch?: boolean;
  }) {
    this.cacheDir = options?.cacheDir ?? getDefaultCacheDir();
    this.ttlMs = options?.ttlMs ?? DEFAULT_TTL_MS;
    this.enableNetworkFetch = options?.enableNetworkFetch ?? true;
  }

  async getSchema(input: {
    cacheKey: string;
    remoteUrl: string | null;
    bundledFallback: Record<string, unknown>;
    forceRefresh?: boolean;
  }): Promise<LoadedSchema> {
    const { cacheKey, remoteUrl, bundledFallback, forceRefresh = false } = input;
    const now = Date.now();

    if (!forceRefresh) {
      const inMem = this.memoryCache.get(cacheKey);
      if (inMem && inMem.expiresAt > now) {
        return inMem.loaded;
      }
    }

    if (!remoteUrl) {
      const fallback: LoadedSchema = { schema: bundledFallback, source: "bundled_fallback" };
      this.memoryCache.set(cacheKey, { loaded: fallback, expiresAt: now + this.ttlMs });
      return fallback;
    }

    const safeKey = cacheKey.replace(/[^a-zA-Z0-9._-]/g, "_");
    const schemaPath = join(this.cacheDir, `${safeKey}.schema.json`);
    const metaPath = join(this.cacheDir, `${safeKey}.meta.json`);

    let diskSchema: Record<string, unknown> | null = null;
    let diskMeta: CachedSchemaMeta | null = null;

    try {
      const [rawSchema, rawMeta] = await Promise.all([
        readFile(schemaPath, "utf8"),
        readFile(metaPath, "utf8"),
      ]);
      const parsedSchema = JSON.parse(rawSchema) as unknown;
      const parsedMeta = JSON.parse(rawMeta) as CachedSchemaMeta;
      if (parsedMeta?.url === remoteUrl && Number.isFinite(parsedMeta.fetchedAt) &&
          parsedSchema && typeof parsedSchema === "object" && !Array.isArray(parsedSchema)) {
        diskSchema = parsedSchema as Record<string, unknown>;
        diskMeta = parsedMeta;
      }
    } catch {
      // No disk cache yet
    }

    if (!forceRefresh && diskSchema && diskMeta && now - diskMeta.fetchedAt < this.ttlMs) {
      const loaded: LoadedSchema = { schema: diskSchema, source: "remote_cache" };
      this.memoryCache.set(cacheKey, { loaded, expiresAt: diskMeta.fetchedAt + this.ttlMs });
      return loaded;
    }

    if (this.enableNetworkFetch) {
      try {
        const headers: Record<string, string> = {
          Accept: "application/schema+json, application/json",
        };
        if (diskMeta?.etag) {
          headers["If-None-Match"] = diskMeta.etag;
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
        let response: Response;
        try {
          response = await fetch(remoteUrl, { headers, signal: controller.signal });
        } finally {
          clearTimeout(timer);
        }

        if (response.status === 304 && diskSchema) {
          const nextMeta: CachedSchemaMeta = {
            etag: diskMeta?.etag,
            fetchedAt: now,
            url: remoteUrl,
          };
          await mkdir(this.cacheDir, { recursive: true });
          await writeFile(metaPath, JSON.stringify(nextMeta, null, 2), "utf8");
          const loaded: LoadedSchema = { schema: diskSchema, source: "remote_cache" };
          this.memoryCache.set(cacheKey, { loaded, expiresAt: now + this.ttlMs });
          return loaded;
        }

        if (response.ok) {
          const json = (await response.json()) as unknown;
          if (json && typeof json === "object" && !Array.isArray(json)) {
            const schemaObj = json as Record<string, unknown>;
            const nextMeta: CachedSchemaMeta = {
              etag: response.headers.get("etag") ?? undefined,
              fetchedAt: now,
              url: remoteUrl,
            };
            try {
              await mkdir(this.cacheDir, { recursive: true });
              await Promise.all([
                writeFile(schemaPath, JSON.stringify(schemaObj, null, 2), "utf8"),
                writeFile(metaPath, JSON.stringify(nextMeta, null, 2), "utf8"),
              ]);
            } catch {
              // Ignore disk cache write error
            }
            const loaded: LoadedSchema = { schema: schemaObj, source: "remote_cache" };
            this.memoryCache.set(cacheKey, { loaded, expiresAt: now + this.ttlMs });
            return loaded;
          }
        }
      } catch {
        // Offline or unreachable — fall back to disk cache or bundled snapshot
      }
    }

    if (diskSchema) {
      const loaded: LoadedSchema = { schema: diskSchema, source: "remote_cache" };
      this.memoryCache.set(cacheKey, { loaded, expiresAt: now + Math.min(this.ttlMs, 5 * 60 * 1000) });
      return loaded;
    }

    const fallback: LoadedSchema = { schema: bundledFallback, source: "bundled_fallback" };
    this.memoryCache.set(cacheKey, { loaded: fallback, expiresAt: now + Math.min(this.ttlMs, 5 * 60 * 1000) });
    return fallback;
  }
}
