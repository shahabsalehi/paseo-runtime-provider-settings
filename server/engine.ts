import { readFile } from "node:fs/promises";
import { relative } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type {
  ConfigState,
  JsonPathSegment,
  RawTextState,
  ScopeFileState,
  ScopeKind,
  TargetDescriptor,
} from "../shared/contracts";
import { atomicWriteText, CONFIG_CHANGED, readConfigText, revisionOf, serializeWrite } from "./atomic-fs";
import type { FormatCodec } from "./codecs/types";
import type { ProviderCatalogService } from "./drivers/catalog";
import type { ProviderConfigDriver, ResolvedScopeFile } from "./drivers/types";
import { resolveWithAncestors } from "./drivers/workspace-files";
import { mergeScopedLayers, readOwnConfigPath, redactConfigSecrets, restoreMaskedSecrets } from "./provenance";
import type { SchemaCacheService } from "./schema-cache";
import { normalizeSchemaToUiNodes } from "./schema-normalizer";
import { SchemaValidator } from "./schema-validator";
import type { AllowedWorkspaceResolver } from "./workspace-guard";

async function resolveScopeFiles(
  driver: ProviderConfigDriver,
  targetId: string,
  workspace: { workspacePath: string; projectRootPath: string } | null,
  profileName?: string,
) {
  if (profileName !== undefined && !driver.listProfiles) throw new Error("This runtime does not support named profiles.");
  const files = await driver.resolveScopeFiles({ targetId, ...workspace, profileName });
  if (!workspace) return files.map((file) => ({ ...file, shared: false }));
  const paths = await Promise.all(files.map((file) => resolveWithAncestors(file.filePath)));
  return files.map((file, i) => ({
    ...file,
    shared: (file.scope === "workspace" || file.scope === "workspace_local") &&
      paths.some((path, j) => i !== j && relative(paths[i]!, path) === ""),
  }));
}

const SHARED_SCOPE_ERROR = "This workspace scope shares a file with another scope. Choose a separate scope to edit it.";

type FileLocator = {
  providerId: string;
  targetId: string;
  scope: ScopeKind;
  profileName?: string;
  revision?: string;
  workspacePath?: string;
  filePath?: string;
};

function selectScopeFile(files: (ResolvedScopeFile & { shared: boolean })[], input: FileLocator) {
  const candidates = files.filter((file) => file.scope === input.scope);
  if (input.filePath !== undefined) {
    const selected = candidates.find((file) => file.filePath === input.filePath);
    if (!selected) throw new Error(`Scope "${input.scope}" is not supported for that file. Reload and select a file again.`);
    return selected;
  }
  if (candidates.length > 1 && candidates.some((file) => file.writable)) {
    throw new Error("Choose a configuration file before editing this scope.");
  }
  return candidates.find((file) => file.exists) ?? candidates[0];
}

export class ProviderSettingsEngine {
  private readonly catalog: ProviderCatalogService;
  private readonly schemaCache: SchemaCacheService;
  private readonly validator: SchemaValidator;
  private readonly workspaceGuard: AllowedWorkspaceResolver;
  private readonly backupDir?: string;

  constructor(deps: {
    catalog: ProviderCatalogService;
    schemaCache: SchemaCacheService;
    validator?: SchemaValidator;
    workspaceGuard: AllowedWorkspaceResolver;
    backupDir?: string;
  }) {
    this.catalog = deps.catalog;
    this.schemaCache = deps.schemaCache;
    this.backupDir = deps.backupDir;
    this.validator = deps.validator ?? new SchemaValidator();
    this.workspaceGuard = deps.workspaceGuard;
  }

  private async loadSchema(driver: ProviderConfigDriver, target: TargetDescriptor, forceRefresh?: boolean) {
    const bundledFallback = await driver.getBundledSchema(target.id, forceRefresh);
    const loaded = await this.schemaCache.getSchema({
      cacheKey: `${driver.id}:${target.id}`,
      remoteUrl: target.schemaUrl,
      bundledFallback,
      forceRefresh,
    });
    if (loaded.source === "remote_cache" && loaded.schema.properties && typeof loaded.schema.properties === "object") {
      const validate = this.validator.compile(loaded.schema);
      if (validate) return { ...loaded, validate };
    }
    const validate = this.validator.compile(bundledFallback);
    if (!validate) throw new Error(`Failed to compile configuration schema for ${driver.id}:${target.id}.`);
    return { schema: bundledFallback, source: "bundled_fallback" as const, validate };
  }

  async listProvidersAndWorkspaces(context?: PluginHandlerContext) {
    const [providers, workspaces] = await Promise.all([
      this.catalog.listProviders(context),
      this.workspaceGuard.listWorkspaces(context),
    ]);
    return { providers, workspaces };
  }

  async getConfigState(
    input: {
      providerId: string;
      targetId: string;
      workspacePath?: string;
      forceSchemaRefresh?: boolean;
      profileName?: string;
    },
    context?: PluginHandlerContext,
  ): Promise<ConfigState> {
    const driver = this.catalog.getDriver(input.providerId);
    const target = driver.targets.find((t) => t.id === input.targetId);
    if (!target) {
      throw new Error(`Unknown configuration target "${input.targetId}" for provider "${driver.id}".`);
    }

    const workspace = input.workspacePath ? await this.workspaceGuard.resolveWorkspace(input.workspacePath, context) : null;
    const verifiedWorkspacePath = workspace?.workspacePath ?? null;
    const loadedSchema = await this.loadSchema(driver, target, input.forceSchemaRefresh);

    const schemaNodes = normalizeSchemaToUiNodes({
      providerId: driver.id,
      targetId: target.id,
      rawSchema: loadedSchema.schema,
    });

    const codec = driver.getCodec(target.id);
    const [resolvedFiles, profiles] = await Promise.all([
      resolveScopeFiles(driver, target.id, workspace, input.profileName),
      driver.listProfiles?.(),
    ]);

    const scopeStates: ScopeFileState[] = [];
    for (const file of resolvedFiles) {
      if (!file.exists || file.shared) {
        scopeStates.push({
          scope: file.scope,
          label: file.label,
          filePath: file.filePath,
          exists: file.exists,
          revision: file.scope === "profile" ? revisionOf(file.filePath, null) : undefined,
          writable: file.writable && !file.shared,
          parseErrors: [],
          validationErrors: [],
          values: {},
        });
        continue;
      }

      let rawText = "";
      try {
        rawText = await readFile(file.filePath, "utf8");
      } catch (err) {
        scopeStates.push({
          scope: file.scope,
          label: file.label,
          filePath: file.filePath,
          exists: true,
          writable: false,
          parseErrors: [
            {
              message: err instanceof Error ? err.message : "Failed to read file",
              line: 1,
              column: 1,
            },
          ],
          validationErrors: [],
          values: {},
        });
        continue;
      }

      const parsed = (file.codec ?? codec).parse(rawText);
      const validationErrors =
        parsed.errors.length === 0
          ? loadedSchema.validate(parsed.validationData ?? parsed.data)
          : [];

      redactConfigSecrets(parsed.data);
      scopeStates.push({
        scope: file.scope,
        label: file.label,
        filePath: file.filePath,
        exists: true,
        revision: file.scope === "profile" ? revisionOf(file.filePath, rawText) : undefined,
        writable: file.writable,
        parseErrors: parsed.errors,
        validationErrors,
        values: parsed.data,
      });
    }

    const arrays = driver.getConcatenatedRootArrays?.(target.id);
    const mergeRule = driver.getMergeRule?.(target.id);
    const merged = mergeScopedLayers(scopeStates, arrays, mergeRule);
    // Private overrides participate in Effective, never in the form for a shared file.
    let sharedView: ConfigState["sharedView"];
    if (scopeStates.some((s) => s.scope === "workspace_local" && s.writable && s.exists)) {
      const { effectiveConfig, provenance } = mergeScopedLayers(
        scopeStates.filter((s) => s.scope !== "workspace_local"), arrays, mergeRule,
      );
      sharedView = { effectiveConfig, provenance };
    }

    const [runtimeNotices, markdownAgents] = await Promise.all([
      driver.collectRuntimeNotices
        ? driver.collectRuntimeNotices({
            targetId: target.id,
            workspacePath: verifiedWorkspacePath,
            context,
          })
        : Promise.resolve([]),
      driver.discoverMarkdownAgents
        ? driver.discoverMarkdownAgents({ workspacePath: verifiedWorkspacePath, projectRootPath: workspace?.projectRootPath })
        : Promise.resolve([]),
    ]);

    return {
      providerId: driver.id,
      providerLabel: driver.label,
      profiles,
      target,
      workspacePath: verifiedWorkspacePath,
      schemaSource: loadedSchema.source,
      schemaNodes,
      scopes: scopeStates,
      effectiveConfig: merged.effectiveConfig,
      provenance: merged.provenance,
      sharedView,
      secretMaskMap: merged.secretMaskMap,
      runtimeNotices: resolvedFiles.some((file) => file.shared)
        ? [...runtimeNotices, { id: "shared-workspace-config", severity: "warning", title: "Shared configuration file", message: SHARED_SCOPE_ERROR }]
        : runtimeNotices,
      markdownAgents,
    };
  }

  async updateSetting(
    input: FileLocator & {
      jsonPath: readonly JsonPathSegment[];
      value: unknown;
      createOnly?: boolean;
    },
    context?: PluginHandlerContext,
  ): Promise<ConfigState> {
    if (input.jsonPath.length === 0) {
      throw new Error("jsonPath must contain at least one segment.");
    }
    return this.mutateScopeDocument(
      input,
      (codec, existingText, schemaUrl, existingData) => {
        if (input.createOnly && readOwnConfigPath(existingData, input.jsonPath) !== undefined) {
          throw new Error("This entry already exists. Edit the existing entry or choose another ID.");
        }
        return codec.setPath(
          existingText,
          input.jsonPath,
          restoreMaskedSecrets(input.value, existingData, input.jsonPath, codec.format.toUpperCase()),
          { schemaUrl },
        );
      },
      context,
    );
  }

  async deleteSetting(
    input: FileLocator & {
      jsonPath: readonly JsonPathSegment[];
    },
    context?: PluginHandlerContext,
  ): Promise<ConfigState> {
    if (input.jsonPath.length === 0) {
      throw new Error("jsonPath must contain at least one segment.");
    }
    return this.mutateScopeDocument(
      input,
      (codec, existingText) => codec.deletePath(existingText, input.jsonPath),
      context,
    );
  }

  async getRawText(
    input: FileLocator,
    context?: PluginHandlerContext,
  ): Promise<RawTextState> {
    const driver = this.catalog.getDriver(input.providerId);
    const target = driver.targets.find((t) => t.id === input.targetId);
    if (!target) {
      throw new Error(`Unknown configuration target "${input.targetId}" for provider "${driver.id}".`);
    }

    const workspace = input.workspacePath ? await this.workspaceGuard.resolveWorkspace(input.workspacePath, context) : null;
    if ((input.scope === "workspace" || input.scope === "workspace_local") && !workspace) {
      throw new Error("workspacePath is required when reading workspace scope.");
    }

    // A selector may only choose among files the driver resolved for this scope.
    const files = await resolveScopeFiles(driver, target.id, workspace, input.profileName);
    const targetFile = selectScopeFile(files, input);
    if (!targetFile) {
      throw new Error(`Scope "${input.scope}" is not supported for target "${target.id}".`);
    }

    if (targetFile.shared) throw new Error(SHARED_SCOPE_ERROR);

    const codec = targetFile.codec ?? driver.getCodec(target.id);
    const diskText = await readConfigText(targetFile.filePath);
    const content = diskText ?? codec.createInitialDocument(target.schemaUrl);
    const parsed = codec.parse(content);
    const { validate } = await this.loadSchema(driver, target);
    const validationErrors = parsed.errors.length === 0 ? validate(parsed.validationData ?? parsed.data) : [];

    return {
      providerId: driver.id,
      targetId: target.id,
      scope: targetFile.scope,
      filePath: targetFile.filePath,
      exists: diskText !== null,
      revision: revisionOf(targetFile.filePath, diskText),
      writable: targetFile.writable,
      content,
      parseErrors: parsed.errors,
      validationErrors,
    };
  }

  async saveRawText(
    input: FileLocator & {
      content: string;
      revision: string;
    },
    context?: PluginHandlerContext,
  ): Promise<ConfigState> {
    return this.mutateScopeDocument(
      input,
      (_codec) => (input.content.endsWith("\n") ? input.content : `${input.content}\n`),
      context,
    );
  }

  private async mutateScopeDocument(
    locator: FileLocator & ({ jsonPath: readonly JsonPathSegment[] } | { revision: string }),
    produceNextText: (
      codec: FormatCodec,
      existingText: string,
      schemaUrl: string | null,
      existingData: Record<string, unknown>,
    ) => string,
    context?: PluginHandlerContext,
  ): Promise<ConfigState> {
    const driver = this.catalog.getDriver(locator.providerId);
    const target = driver.targets.find((t) => t.id === locator.targetId);
    if (!target) {
      throw new Error(`Unknown configuration target "${locator.targetId}" for provider "${driver.id}".`);
    }

    const workspace = locator.workspacePath ? await this.workspaceGuard.resolveWorkspace(locator.workspacePath, context) : null;
    if ((locator.scope === "workspace" || locator.scope === "workspace_local") && !workspace) {
      throw new Error("workspacePath is required when modifying workspace settings.");
    }

    const files = await resolveScopeFiles(driver, target.id, workspace, locator.profileName);
    const scopeFile = selectScopeFile(files, locator);
    if (!scopeFile) {
      throw new Error(`Scope "${locator.scope}" is not available for target "${target.id}".`);
    }
    if (scopeFile.shared) throw new Error(SHARED_SCOPE_ERROR);
    if (!scopeFile.writable) {
      throw new Error(`Scope "${locator.scope}" is read-only (${scopeFile.filePath}).`);
    }

    const codec = scopeFile.codec ?? driver.getCodec(target.id);
    const path = await resolveWithAncestors(scopeFile.filePath);
    if (locator.scope !== "global" && path !== scopeFile.filePath) throw new Error(CONFIG_CHANGED);
    const { validate } = await this.loadSchema(driver, target);
    await serializeWrite(path, async () => {
      // A file or its parent may have become a symlink during a refresh or queued write.
      if (await resolveWithAncestors(path) !== path) throw new Error(CONFIG_CHANGED);
      const previous = await readConfigText(path);
      const structured = "jsonPath" in locator;
      if ((!structured || locator.scope === "profile") && locator.revision !== revisionOf(scopeFile.filePath, previous)) {
        throw new Error(CONFIG_CHANGED);
      }
      const existing = structured && previous !== null ? codec.parse(previous) : undefined;
      const firstErr = existing?.errors[0];
      if (firstErr) {
        throw new Error(
          `Existing file has syntax error at line ${firstErr.line}, column ${firstErr.column}: ${firstErr.message}. Fix it in Raw ${target.format.toUpperCase()} view first.`,
        );
      }

      const nextText = produceNextText(codec, previous ?? "", target.schemaUrl, existing?.data ?? {});
      if (structured && nextText === (previous ?? "")) return;
      const parsed = codec.parse(nextText);
      const syntax = parsed.errors[0];
      if (syntax) {
        throw new Error(`Syntax error at line ${syntax.line}, column ${syntax.column}: ${syntax.message}`);
      }

      const issues = validate(parsed.validationData ?? parsed.data);
      if (issues.length) {
        const formatted = issues.slice(0, 4).map((i) => `${i.path}: ${i.message}`).join("; ");
        throw new Error(`Schema validation failed — ${formatted}`);
      }
      driver.validateWrite?.(parsed.data, structured ? locator.jsonPath : undefined, locator.scope);
      if (nextText !== previous) {
        await atomicWriteText(path, nextText, {
          previous,
          backupDir: this.backupDir,
          mode: locator.scope === "workspace" ? 0o644 : 0o600,
        });
      }
    });
    return this.getConfigState(locator, context);
  }
}
