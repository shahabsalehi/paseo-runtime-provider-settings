import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const MASKED_SECRET = "[Paseo: secret hidden]";

export const ConfigFormatSchema = z.enum(["jsonc", "json", "yaml", "toml"]);
export type ConfigFormat = z.infer<typeof ConfigFormatSchema>;

export const ScopeKindSchema = z.enum(["system", "global", "project", "workspace", "workspace_local", "managed"]);
export type ScopeKind = z.infer<typeof ScopeKindSchema>;

export const ScopeDescriptorSchema = z.object({
  id: ScopeKindSchema,
  label: z.string(),
  description: z.string(),
  writable: z.boolean(),
});
export type ScopeDescriptor = z.infer<typeof ScopeDescriptorSchema>;

export const TargetDescriptorSchema = z.object({
  id: z.string(),
  label: z.string(),
  shortLabel: z.string(),
  description: z.string(),
  format: ConfigFormatSchema,
  schemaUrl: z.string().nullable(),
  hotReloads: z.boolean(),
  reloadHint: z.string(),
  scopes: z.array(ScopeDescriptorSchema),
});
export type TargetDescriptor = z.infer<typeof TargetDescriptorSchema>;

export function normalizeRuntimeId(provider: string): string {
  const id = provider.split("/", 1)[0]!.trim().toLowerCase();
  if (id === "oh-my-pi") return "omp";
  if (id === "claude-code") return "claude";
  if (id === "openai-codex") return "codex";
  return id === "gemini-cli" ? "gemini" : id;
}

export const ProviderSummarySchema = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string(),
  format: ConfigFormatSchema,
  paseoProviderIds: z.array(z.string()),
  detectedVersion: z.string().nullable(),
  globalConfigPath: z.string(),
  workspaceConfigHint: z.string(),
  targets: z.array(TargetDescriptorSchema),
});
export type ProviderSummary = z.infer<typeof ProviderSummarySchema>;

export const UiFieldKindSchema = z.enum([
  "boolean",
  "string",
  "number",
  "integer",
  "enum",
  "string_array",
  "object",
  "record",
  "union",
  "json",
]);
export type UiFieldKind = z.infer<typeof UiFieldKindSchema>;

export const CustomWidgetKindSchema = z.enum([
  "secret",
  "model",
  "default_agent",
  "permissions_v2",
  "permission_v1",
  "mcp_servers",
  "providers_map",
  "agents_map",
  "plugin_directives",
]);
export type CustomWidgetKind = z.infer<typeof CustomWidgetKindSchema>;

export type JsonPathSegment = string | number;
export type UpdateConfigPath = (
  path: readonly JsonPathSegment[],
  value: unknown,
  options?: { createOnly?: boolean; onSuccess?: () => void },
) => void;

export const JsonPathSegmentSchema = z.union([z.string(), z.number()]);
export const JsonPathSchema = z.array(JsonPathSegmentSchema);

export interface UiSchemaVariant {
  id: string;
  label: string;
  description?: string;
  node: UiSchemaNode;
}

export interface UiSchemaNode {
  key: string;
  title: string;
  description: string;
  section: string;
  kind: UiFieldKind;
  widget: CustomWidgetKind | null;
  deprecated: boolean;
  required: boolean;
  defaultValue?: unknown;
  enumValues?: (string | number | boolean)[];
  pattern?: string;
  minimum?: number;
  maximum?: number;
  placeholder?: string;
  properties?: UiSchemaNode[];
  additionalProperties?: boolean;
  valueSchema?: UiSchemaNode;
  variants?: UiSchemaVariant[];
}

export const UiSchemaNodeSchema: z.ZodType<UiSchemaNode> = z.lazy(() =>
  z.object({
    key: z.string(),
    title: z.string(),
    description: z.string(),
    section: z.string(),
    kind: UiFieldKindSchema,
    widget: CustomWidgetKindSchema.nullable(),
    deprecated: z.boolean(),
    required: z.boolean(),
    defaultValue: z.unknown().optional(),
    enumValues: z.array(z.union([z.string(), z.number(), z.boolean()])).optional(),
    pattern: z.string().optional(),
    minimum: z.number().optional(),
    maximum: z.number().optional(),
    placeholder: z.string().optional(),
    properties: z.array(UiSchemaNodeSchema).optional(),
    additionalProperties: z.boolean().optional(),
    valueSchema: UiSchemaNodeSchema.optional(),
    variants: z
      .array(
        z.object({
          id: z.string(),
          label: z.string(),
          description: z.string().optional(),
          node: UiSchemaNodeSchema,
        }),
      )
      .optional(),
  }),
);

export const ParseIssueSchema = z.object({
  message: z.string(),
  line: z.number(),
  column: z.number(),
});
export type ParseIssue = z.infer<typeof ParseIssueSchema>;

export const ValidationIssueSchema = z.object({
  path: z.string(),
  message: z.string(),
});
export type ValidationIssue = z.infer<typeof ValidationIssueSchema>;

export const ScopeFileStateSchema = z.object({
  scope: ScopeKindSchema,
  label: z.string(),
  filePath: z.string(),
  exists: z.boolean(),
  writable: z.boolean(),
  parseErrors: z.array(ParseIssueSchema),
  validationErrors: z.array(ValidationIssueSchema),
  values: z.record(z.string(), z.unknown()),
});
export type ScopeFileState = z.infer<typeof ScopeFileStateSchema>;

export const ProvenanceEntrySchema = z.object({
  sourceScope: ScopeKindSchema,
  overriddenScopes: z.array(ScopeKindSchema),
  inheritedValue: z.unknown().optional(),
  inheritedFrom: ScopeKindSchema.nullable(),
  lockedByManaged: z.boolean(),
  mergesWorkspaceList: z.boolean().optional(),
});
export type ProvenanceEntry = z.infer<typeof ProvenanceEntrySchema>;

export const RuntimeNoticeSchema = z.object({
  id: z.string(),
  severity: z.enum(["info", "warning"]),
  title: z.string(),
  message: z.string(),
});
export type RuntimeNotice = z.infer<typeof RuntimeNoticeSchema>;

export const ConfigStateSchema = z.object({
  providerId: z.string(),
  providerLabel: z.string(),
  target: TargetDescriptorSchema,
  workspacePath: z.string().nullable(),
  schemaSource: z.enum(["remote_cache", "bundled_fallback"]),
  schemaNodes: z.array(UiSchemaNodeSchema),
  scopes: z.array(ScopeFileStateSchema),
  effectiveConfig: z.record(z.string(), z.unknown()),
  provenance: z.record(z.string(), ProvenanceEntrySchema),
  sharedView: z.object({
    effectiveConfig: z.record(z.string(), z.unknown()),
    provenance: z.record(z.string(), ProvenanceEntrySchema),
  }).optional(),
  secretMaskMap: z.record(z.string(), z.boolean()),
  runtimeNotices: z.array(RuntimeNoticeSchema),
  markdownAgents: z.array(
    z.object({
      name: z.string(),
      scope: z.enum(["global", "workspace"]),
      filePath: z.string(),
    }),
  ),
});
export type ConfigState = z.infer<typeof ConfigStateSchema>;

export const RawTextStateSchema = z.object({
  providerId: z.string(),
  targetId: z.string(),
  scope: ScopeKindSchema,
  filePath: z.string(),
  exists: z.boolean(),
  writable: z.boolean(),
  content: z.string(),
  revision: z.string().min(1),
  parseErrors: z.array(ParseIssueSchema),
  validationErrors: z.array(ValidationIssueSchema),
});
export type RawTextState = z.infer<typeof RawTextStateSchema>;

export const WorkspaceSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  directory: z.string(),
  projectRootPath: z.string().nullable(),
  kind: z.string(),
});
export type WorkspaceSummary = z.infer<typeof WorkspaceSummarySchema>;

export const listRuntimeActionsRpc = defineRpc({
  name: "provider-settings.list-runtime-actions",
  input: z.object({}),
  output: z.array(ProviderSummarySchema.pick({ id: true, label: true })),
});

export const listProvidersRpc = defineRpc({
  name: "provider-settings.list-providers",
  input: z.object({}),
  output: z.object({
    providers: z.array(ProviderSummarySchema),
    workspaces: z.array(WorkspaceSummarySchema),
  }),
});

export const getPaseoLaunchPolicyRpc = defineRpc({
  name: "provider-settings.get-paseo-launch-policy",
  input: z.object({ paseoProviderId: z.string() }),
  output: z.object({
    tools: z.enum(["automatic", "limited", "host-off", "provider-off"]),
    hasProviderOptions: z.boolean(),
  }),
});

export const getConfigStateRpc = defineRpc({
  name: "provider-settings.get-config-state",
  input: z.object({
    providerId: z.string(),
    targetId: z.string(),
    workspacePath: z.string().optional(),
  }),
  output: ConfigStateSchema,
});

export const updateSettingRpc = defineRpc({
  name: "provider-settings.update-setting",
  input: z.object({
    providerId: z.string(),
    targetId: z.string(),
    scope: ScopeKindSchema,
    workspacePath: z.string().optional(),
    jsonPath: JsonPathSchema,
    value: z.unknown(),
    createOnly: z.boolean().optional(),
  }),
  output: ConfigStateSchema,
});

export const deleteSettingRpc = defineRpc({
  name: "provider-settings.delete-setting",
  input: z.object({
    providerId: z.string(),
    targetId: z.string(),
    scope: ScopeKindSchema,
    workspacePath: z.string().optional(),
    jsonPath: JsonPathSchema,
  }),
  output: ConfigStateSchema,
});

export const getRawTextRpc = defineRpc({
  name: "provider-settings.get-raw-text",
  input: z.object({
    providerId: z.string(),
    targetId: z.string(),
    scope: ScopeKindSchema,
    workspacePath: z.string().optional(),
    filePath: z.string().optional(),
  }),
  output: RawTextStateSchema,
});

export const saveRawTextRpc = defineRpc({
  name: "provider-settings.save-raw-text",
  input: z.object({
    providerId: z.string(),
    targetId: z.string(),
    scope: ScopeKindSchema,
    workspacePath: z.string().optional(),
    content: z.string(),
    revision: z.string().min(1),
  }),
  output: ConfigStateSchema,
});

export const refreshSchemasRpc = defineRpc({
  name: "provider-settings.refresh-schemas",
  input: z.object({
    providerId: z.string(),
    targetId: z.string().optional(),
    workspacePath: z.string().optional(),
  }),
  output: ConfigStateSchema,
});

export function getNewEntryId(input: string, entries: Readonly<Record<string, unknown>>): string | undefined {
  const id = input.trim();
  return id && !Object.hasOwn(entries, id) ? id : undefined;
}

export function encodePathKey(segments: readonly JsonPathSegment[]): string {
  return segments.map((seg) => String(seg).replace(/~/g, "~0").replace(/\//g, "~1")).join("/");
}
