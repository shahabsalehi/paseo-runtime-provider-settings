import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type {
  ConfigFormat,
  JsonPathSegment,
  RuntimeNotice,
  ScopeKind,
  TargetDescriptor,
} from "../../shared/contracts";
import type { FormatCodec } from "../codecs/types";

export interface ResolvedScopeFile {
  scope: ScopeKind;
  label: string;
  filePath: string;
  exists: boolean;
  writable: boolean;
  codec?: FormatCodec;
}

export type ConfigMergeMode = "append" | "prepend" | "union" | "replace" | "inherit";
export type ConfigMergeRule = (path: readonly JsonPathSegment[], scope: ScopeKind, value: unknown) => ConfigMergeMode | undefined;

export interface DiscoveredMarkdownAgent {
  name: string;
  scope: "global" | "workspace";
  filePath: string;
}

export interface ProviderConfigDriver {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly format: ConfigFormat;
  readonly targets: readonly TargetDescriptor[];
  /** Executables that count as this runtime when Paseo has no configured command. */
  readonly binaryNames?: readonly string[];

  getCodec(targetId: string): FormatCodec;
  getBundledSchema(targetId: string, refresh?: boolean): Record<string, unknown> | Promise<Record<string, unknown>>;
  getConcatenatedRootArrays?(targetId: string): readonly string[] | undefined;
  getMergeRule?(targetId: string): ConfigMergeRule | undefined;
  validateWrite?(data: Record<string, unknown>, path: readonly JsonPathSegment[] | undefined, scope: ScopeKind): void;
  listProfiles?(): Promise<string[]>;
  getGlobalPrimaryPath(): string;
  getManagedDirectory?(): string | undefined;
  getWorkspaceConfigHint(): string;
  /** Absolute executable Paseo configured for this runtime, when known. */
  setLaunchBinary?(binary: string | null): void;

  resolveScopeFiles(input: {
    targetId: string;
    profileName?: string;
    workspacePath?: string | null;
    projectRootPath?: string | null;
  }): Promise<ResolvedScopeFile[]>;

  discoverMarkdownAgents?(input: {
    workspacePath?: string | null;
    projectRootPath?: string | null;
  }): Promise<DiscoveredMarkdownAgent[]>;

  collectRuntimeNotices?(input: {
    targetId: string;
    workspacePath?: string | null;
    context?: PluginHandlerContext;
  }): Promise<RuntimeNotice[]>;
}
