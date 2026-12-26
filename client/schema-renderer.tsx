import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  encodePathKey,
  getNewEntryId,
  type JsonPathSegment,
  type ProvenanceEntry,
  type ScopeKind,
  type UiSchemaNode,
  type UiSchemaVariant,
  type UpdateConfigPath,
} from "../shared/contracts";
import { SafeCodeInput } from "./code-input";
import { FieldHeader } from "./provenance-header";
import {
  AgentsMapWidget,
  McpServersWidget,
  ModelFieldWidget,
  PermissionsV2Widget,
  PermissionV1Widget,
  ProvidersMapWidget,
  SecretValueControl,
} from "./widgets";

export function readAtPath(root: Record<string, unknown>, path: readonly JsonPathSegment[]): unknown {
  let cursor: unknown = root;
  for (const seg of path) {
    const key = String(seg);
    if (!cursor || typeof cursor !== "object" || !Object.hasOwn(cursor, key)) {
      return undefined;
    }
    cursor = (cursor as Record<string, unknown>)[key];
  }
  return cursor;
}

function configuredModelIds(root: Record<string, unknown>): string[] {
  const providers = readAtPath(root, ["providers"]);
  if (!providers || typeof providers !== "object") return [];
  return Object.keys(providers).flatMap((provider) => {
    const models = readAtPath(root, ["providers", provider, "models"]);
    return models && typeof models === "object"
      ? Object.keys(models).map((model) => `${provider}/${model}`)
      : [];
  }).sort();
}

function guessMatchingVariantIndex(variants: readonly UiSchemaVariant[], value: unknown): number {
  if (value === undefined) return 0;
  for (let i = 0; i < variants.length; i++) {
    const node = variants[i]!.node;
    const k = node.kind;
    if (k === "enum" && node.enumValues?.some((choice) => choice === value)) return i;
    if (typeof value === "boolean" && k === "boolean") return i;
    if (typeof value === "string" && k === "string") return i;
    if (typeof value === "number" && (k === "number" || k === "integer")) return i;
    if (Array.isArray(value) && (k === "string_array" || k === "json")) return i;
    if (typeof value === "object" && value !== null && !Array.isArray(value) && (k === "object" || k === "record")) {
      return i;
    }
  }
  return 0;
}

export interface SchemaNodeEditorProps {
  theme: PluginTheme;
  providerId: string;
  formatLabel: string;
  node: UiSchemaNode;
  path: readonly JsonPathSegment[];
  editingScope: ScopeKind;
  isEffectivePreview: boolean;
  localRootValues: Record<string, unknown>;
  effectiveRootValues: Record<string, unknown>;
  provenanceMap: Record<string, ProvenanceEntry>;
  markdownAgents: readonly { name: string; scope: "global" | "workspace"; filePath: string }[];
  isMutating: boolean;
  onUpdatePath: UpdateConfigPath;
  onDeletePath: (path: readonly JsonPathSegment[]) => void;
  hideHeader?: boolean;
  searching?: boolean;
}

export function SchemaNodeEditor({
  theme,
  providerId,
  formatLabel,
  node,
  path,
  editingScope,
  isEffectivePreview,
  localRootValues,
  effectiveRootValues,
  provenanceMap,
  markdownAgents,
  isMutating,
  onUpdatePath,
  onDeletePath,
  hideHeader = false,
  searching = false,
}: SchemaNodeEditorProps) {
  const [editJson, setEditJson] = useState(false);
  const orderedDirectives = node.widget === "plugin_directives";
  const canEditJson = (node.widget !== null && node.widget !== "secret" && node.widget !== "model" && node.widget !== "default_agent") ||
    node.kind === "record" || (node.kind === "object" && Boolean(node.properties?.length));
  const pathKey = encodePathKey(path);
  const provenance = provenanceMap[pathKey];
  const localVal = readAtPath(localRootValues, path);
  const effectiveVal = readAtPath(effectiveRootValues, path);
  const hasLocalValue = localVal !== undefined;
  const inherits = editingScope === "workspace" || editingScope === "workspace_local" || editingScope === "profile";

  // Editing a merged list must never write the inherited entries back to disk.
  const localOnly = orderedDirectives || provenance?.mergesWorkspaceList;
  const displayedVal = isEffectivePreview ? effectiveVal
    : localOnly || hasLocalValue || !inherits ? localVal : effectiveVal;

  const locked = Boolean(provenance?.lockedByManaged);
  const disabled = isEffectivePreview || locked || isMutating;
  const nativeField = !hideHeader && (node.widget === "default_agent" ||
    (!node.widget && (node.kind === "boolean" || node.kind === "enum")));
  const header = !hideHeader && (!nativeField || provenance || node.deprecated) ? (
    <FieldHeader
      theme={theme}
      title={node.title}
      description={node.description}
      metadataOnly={nativeField}
      deprecated={node.deprecated}
      editingScope={editingScope}
      isEffectivePreview={isEffectivePreview}
      orderedDirectives={orderedDirectives}
      hasLocalValue={hasLocalValue}
      provenance={provenance}
      disabled={disabled}
      onReset={() => onDeletePath(path)}
    />
  ) : null;

  return (
    <View style={{ padding: hideHeader || nativeField ? 0 : 12, gap: 8 }}>
      {nativeField ? null : header}

      {canEditJson ? (
        <Pressable accessibilityRole="button" onPress={() => setEditJson(!editJson)}>
          <Text style={{ color: theme.colors.accent, fontSize: 12 }}>
            {editJson ? "Back to form" : orderedDirectives ? "Order and options (JSON)" : "All field options (JSON)"}
          </Text>
        </Pressable>
      ) : null}
      {canEditJson && editJson ? (
        <InlineJsonControl theme={theme} label={node.title} value={isEffectivePreview ? effectiveVal : localVal}
          disabled={disabled} onSave={(value) => onUpdatePath(path, value)} />
      ) : (
        <NodeControlBody
          theme={theme}
          providerId={providerId}
          formatLabel={formatLabel}
          node={node}
          path={path}
          value={displayedVal}
          disabled={disabled}
          editingScope={editingScope}
          isEffectivePreview={isEffectivePreview}
          localRootValues={localRootValues}
          effectiveRootValues={effectiveRootValues}
          provenanceMap={provenanceMap}
          markdownAgents={markdownAgents}
          isMutating={isMutating}
          onUpdatePath={onUpdatePath}
          onDeletePath={onDeletePath}
          searching={searching}
        />
      )}
      {nativeField && header ? <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>{header}</View> : null}
    </View>
  );
}

function NodeControlBody({
  theme,
  providerId,
  formatLabel,
  node,
  path,
  value,
  disabled,
  editingScope,
  isEffectivePreview,
  localRootValues,
  effectiveRootValues,
  provenanceMap,
  markdownAgents,
  isMutating,
  onUpdatePath,
  onDeletePath,
  searching,
}: {
  theme: PluginTheme;
  providerId: string;
  formatLabel: string;
  node: UiSchemaNode;
  path: readonly JsonPathSegment[];
  value: unknown;
  disabled: boolean;
  editingScope: ScopeKind;
  isEffectivePreview: boolean;
  localRootValues: Record<string, unknown>;
  effectiveRootValues: Record<string, unknown>;
  provenanceMap: Record<string, ProvenanceEntry>;
  markdownAgents: readonly { name: string; scope: "global" | "workspace"; filePath: string }[];
  isMutating: boolean;
  onUpdatePath: UpdateConfigPath;
  onDeletePath: (path: readonly JsonPathSegment[]) => void;
  searching: boolean;
}) {
  // Specialized Custom Widgets
  if (node.widget === "plugin_directives") {
    return (
      <PluginDirectivesControl
        theme={theme}
        value={value}
        disabled={disabled}
        onAppend={(directive) => {
          if (Array.isArray(value)) {
            onUpdatePath([...path, value.length], directive);
          } else {
            onUpdatePath(path, [directive]);
          }
        }}
        onRemove={(index) => onDeletePath([...path, index])}
      />
    );
  }
  if (node.widget === "secret") {
    return (
      <SecretValueControl
        theme={theme}
        providerId={providerId}
        formatLabel={formatLabel}
        value={value}
        disabled={disabled}
        onSave={(next) => onUpdatePath(path, next)}
      />
    );
  }
  if (node.widget === "model") {
    return (
      <ModelFieldWidget
        theme={theme}
        value={value}
        disabled={disabled}
        onSave={(next) => onUpdatePath(path, next)}
        modelIds={configuredModelIds(effectiveRootValues)}
      />
    );
  }
  if (node.widget === "default_agent") {
    const configured = readAtPath(effectiveRootValues, ["agents"]);
    const configuredNames = configured && typeof configured === "object" ? Object.keys(configured) : [];
    const names = Array.from(new Set(["build", "plan", ...configuredNames, ...markdownAgents.map((agent) => agent.name)]))
      .filter((name) => readAtPath(effectiveRootValues, ["agents", name, "mode"]) !== "subagent" &&
        readAtPath(effectiveRootValues, ["agents", name, "disabled"]) !== true);
    return (
      <SuggestedAgentControl
        theme={theme}
        node={node}
        names={names}
        value={value}
        disabled={disabled}
        onSave={(next) => onUpdatePath(path, next)}
      />
    );
  }
  if (node.widget === "permissions_v2") {
    return (
      <PermissionsV2Widget
        theme={theme}
        value={value}
        disabled={disabled}
        onSave={(next) => onUpdatePath(path, next)}
      />
    );
  }
  if (node.widget === "permission_v1") {
    return (
      <PermissionV1Widget
        theme={theme}
        value={value}
        disabled={disabled}
        basePath={path}
        onUpdatePath={onUpdatePath}
        onDeletePath={onDeletePath}
      />
    );
  }
  if (node.widget === "mcp_servers") {
    return (
      <McpServersWidget
        theme={theme}
        value={value}
        disabled={disabled}
        onUpdatePath={onUpdatePath}
        onDeletePath={onDeletePath}
      />
    );
  }
  if (node.widget === "providers_map") {
    return (
      <ProvidersMapWidget
        theme={theme}
        value={value}
        disabled={disabled}
        onUpdatePath={onUpdatePath}
        onDeletePath={onDeletePath}
      />
    );
  }
  if (node.widget === "agents_map") {
    return (
      <AgentsMapWidget
        theme={theme}
        value={value}
        markdownAgents={markdownAgents}
        modelIds={configuredModelIds(effectiveRootValues)}
        disabled={disabled}
        onUpdatePath={onUpdatePath}
        onDeletePath={onDeletePath}
      />
    );
  }

  // Generic Schema Controls
  if (node.kind === "boolean") {
    const checked = typeof value === "boolean" ? value : node.defaultValue;
    if (typeof checked === "boolean") {
      return (
        <SettingsSwitch
          label={node.title}
          hint={node.description}
          value={checked}
          disabled={disabled}
          onValueChange={(next) => onUpdatePath(path, next)}
        />
      );
    }
    return (
      <SettingsSelect
        label={node.title}
        hint={node.description}
        value=""
        options={[
          { value: "", label: "Runtime default" },
          { value: "on", label: "On" },
          { value: "off", label: "Off" },
        ]}
        disabled={disabled}
        onValueChange={(choice) => { if (choice) onUpdatePath(path, choice === "on"); }}
      />
    );
  }

  if (node.kind === "enum") {
    const options = node.enumValues ?? [];
    const index = options.findIndex((choice) => choice === (value ?? node.defaultValue));
    return (
      <SettingsSelect
        label={node.title}
        hint={node.description}
        options={[
          ...(index === -1 ? [{ value: "", label: value === undefined ? "Choose…" : String(value) }] : []),
          ...options.map((choice, i) => ({ value: String(i), label: String(choice) })),
        ]}
        value={index === -1 ? "" : String(index)}
        disabled={disabled}
        onValueChange={(id) => {
          if (id !== "") onUpdatePath(path, options[Number(id)]);
        }}
      />
    );
  }

  if (node.kind === "string" || node.kind === "number" || node.kind === "integer") {
    return (
      <PrimitiveInputControl
        theme={theme}
        kind={node.kind}
        value={value}
        placeholder={node.placeholder}
        minimum={node.minimum}
        maximum={node.maximum}
        disabled={disabled}
        onSave={(v) => onUpdatePath(path, v)}
      />
    );
  }

  if (node.kind === "string_array" &&
      (value == null || (Array.isArray(value) && value.every((item) => typeof item === "string")))) {
    return (
      <StringArrayControl
        theme={theme}
        value={value ?? []}
        choices={node.valueSchema?.enumValues?.filter((item): item is string => typeof item === "string")}
        disabled={disabled}
        onSave={(arr, onSuccess) => onUpdatePath(path, arr, { onSuccess })}
      />
    );
  }

  if (node.kind === "union" && node.variants && node.variants.length > 0) {
    return (
      <UnionControl
        theme={theme}
        providerId={providerId}
        formatLabel={formatLabel}
        variants={node.variants}
        path={path}
        value={value}
        disabled={disabled}
        editingScope={editingScope}
        isEffectivePreview={isEffectivePreview}
        localRootValues={localRootValues}
        effectiveRootValues={effectiveRootValues}
        provenanceMap={provenanceMap}
        markdownAgents={markdownAgents}
        isMutating={isMutating}
        onUpdatePath={onUpdatePath}
        onDeletePath={onDeletePath}
      />
    );
  }

  if (node.kind === "object" && node.properties && node.properties.length > 0) {
    return (
      <CollapsibleObjectControl
        theme={theme}
        providerId={providerId}
        formatLabel={formatLabel}
        properties={node.properties}
        searching={searching}
        path={path}
        editingScope={editingScope}
        isEffectivePreview={isEffectivePreview}
        localRootValues={localRootValues}
        effectiveRootValues={effectiveRootValues}
        provenanceMap={provenanceMap}
        markdownAgents={markdownAgents}
        isMutating={isMutating}
        onUpdatePath={onUpdatePath}
        onDeletePath={onDeletePath}
      />
    );
  }

  if (node.kind === "record") {
    return (
      <RecordMapControl
        theme={theme}
        providerId={providerId}
        formatLabel={formatLabel}
        node={node}
        path={path}
        value={value}
        disabled={disabled}
        editingScope={editingScope}
        isEffectivePreview={isEffectivePreview}
        localRootValues={localRootValues}
        effectiveRootValues={effectiveRootValues}
        provenanceMap={provenanceMap}
        markdownAgents={markdownAgents}
        isMutating={isMutating}
        onUpdatePath={onUpdatePath}
        onDeletePath={onDeletePath}
      />
    );
  }

  return (
    <InlineJsonControl
      theme={theme}
      label={node.title}
      value={value}
      disabled={disabled}
      onSave={(parsed) => onUpdatePath(path, parsed)}
    />
  );
}

function SuggestedAgentControl({
  theme, node, names, value, disabled, onSave,
}: {
  theme: PluginTheme;
  node: UiSchemaNode;
  names: string[];
  value: unknown;
  disabled: boolean;
  onSave: (value: string | number) => void;
}) {
  const known = typeof value === "string" && names.includes(value);
  const [customDraft, setCustomDraft] = useState(false);
  useEffect(() => setCustomDraft(false), [value]);
  const custom = customDraft || (typeof value === "string" && !known);
  return (
    <>
      <SettingsSelect
        label={node.title}
        hint={node.description}
        value={custom ? "custom" : known ? `agent:${value}` : ""}
        disabled={disabled}
        options={[
          ...(!known && !custom ? [{ label: "Choose…", value: "" }] : []),
          ...names.map((name) => ({ label: name, value: `agent:${name}` })),
          { label: "Enter agent name", value: "custom" },
        ]}
        onValueChange={(id) => {
          if (!id) return;
          setCustomDraft(id === "custom");
          if (id !== "custom") onSave(id.slice("agent:".length));
        }}
      />
      {custom ? (
        <PrimitiveInputControl
          theme={theme} kind="string" value={value} placeholder="Agent name" disabled={disabled} onSave={onSave}
        />
      ) : null}
    </>
  );
}

function PrimitiveInputControl({
  theme,
  kind,
  value,
  placeholder,
  minimum,
  maximum,
  disabled,
  onSave,
}: {
  theme: PluginTheme;
  kind: "string" | "number" | "integer";
  value: unknown;
  placeholder?: string;
  minimum?: number;
  maximum?: number;
  disabled: boolean;
  onSave: (val: string | number) => void;
}) {
  const initialStr =
    typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
  const [text, setText] = useState(initialStr);
  const [localErr, setLocalErr] = useState<string | null>(null);

  useEffect(() => {
    setText(typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
    setLocalErr(null);
  }, [value]);

  const dirty = text !== initialStr;

  function commit() {
    if (kind === "string") {
      setLocalErr(null);
      onSave(text);
      return;
    }
    const trimmed = text.trim();
    const num = Number(trimmed);
    if (!trimmed || !Number.isFinite(num) || (kind === "integer" && !Number.isInteger(num))) {
      setLocalErr(kind === "integer" ? "Enter a whole number." : "Enter a finite number.");
      return;
    }
    if (Number.isInteger(num) && !Number.isSafeInteger(num)) {
      setLocalErr("This integer cannot be edited precisely here. Use the raw editor.");
      return;
    }
    if (minimum !== undefined && num < minimum) {
      setLocalErr(`Minimum allowed is ${minimum}`);
      return;
    }
    if (maximum !== undefined && num > maximum) {
      setLocalErr(`Maximum allowed is ${maximum}`);
      return;
    }
    setLocalErr(null);
    onSave(num);
  }

  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <SafeCodeInput
          theme={theme}
          monospace
          editable={!disabled}
          keyboardType={kind === "string" ? "default" : "numeric"}
          value={text}
          onChangeText={(t) => {
            setText(t);
            setLocalErr(null);
          }}
          onSubmitEditing={() => {
            if (dirty && !disabled) commit();
          }}
          placeholder={placeholder ?? (kind === "string" ? "Enter value..." : "0")}
          style={{ flex: 1 }}
        />
        {!disabled ? (
          <Pressable
            accessibilityRole="button"
            disabled={!dirty}
            onPress={commit}
            style={{
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderRadius: 6,
              backgroundColor: dirty ? theme.colors.accent : theme.colors.surface2,
            }}
          >
            <Text
              style={{
                color: dirty ? theme.colors.accentForeground : theme.colors.foregroundMuted,
                fontSize: 12,
                fontWeight: "600",
              }}
            >
              Save
            </Text>
          </Pressable>
        ) : null}
      </View>
      {localErr ? (
        <Text style={{ color: theme.colors.statusDanger, fontSize: 11 }}>{localErr}</Text>
      ) : null}
    </View>
  );
}

function PluginDirectivesControl({
  theme,
  value,
  disabled,
  onAppend,
  onRemove,
}: {
  theme: PluginTheme;
  value: unknown;
  disabled: boolean;
  onAppend: (directive: string) => void;
  onRemove: (index: number) => void;
}) {
  const entries = Array.isArray(value) ? value : [];
  const [draft, setDraft] = useState("");
  useEffect(() => setDraft(""), [entries.length]);

  function append() {
    const directive = draft.trim();
    if (directive && !disabled) onAppend(directive);
  }

  return (
    <View style={{ gap: 8 }}>
      {entries.length === 0 ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>No directives in this view.</Text>
      ) : entries.map((entry, index) => {
        const name = typeof entry === "string" ? entry : typeof entry?.package === "string" ? entry.package : "Invalid directive";
        return (
          <View key={index} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text style={{ color: theme.colors.foreground, flex: 1 }}>{index + 1}. {name}</Text>
            {!disabled ? (
              <Pressable accessibilityRole="button" accessibilityLabel={`Remove directive ${index + 1}: ${name}`} onPress={() => onRemove(index)}>
                <Icon name="Trash2" size={14} color={theme.colors.statusDanger} />
              </Pressable>
            ) : null}
          </View>
        );
      })}
      {!disabled ? (
        <>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
            Add a package, local path, or disable directive like -plugin.id. OpenCode applies entries in order.
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <SafeCodeInput
              theme={theme}
              monospace
              value={draft}
              onChangeText={setDraft}
              onSubmitEditing={append}
              placeholder="Package, path, or directive"
              style={{ flex: 1 }}
            />
            <Pressable accessibilityRole="button" disabled={!draft.trim()} onPress={append}>
              <Text style={{ color: draft.trim() ? theme.colors.accent : theme.colors.foregroundMuted }}>
                Add directive
              </Text>
            </Pressable>
          </View>
        </>
      ) : null}
    </View>
  );
}

function StringArrayControl({
  theme,
  value,
  choices,
  disabled,
  onSave,
}: {
  theme: PluginTheme;
  value: readonly string[];
  choices?: readonly string[];
  disabled: boolean;
  onSave: (next: string[], onSuccess?: () => void) => void;
}) {
  const [draft, setDraft] = useState("");

  function append() {
    const item = draft.trim();
    if (item && !disabled) onSave([...value, item], () => setDraft(""));
  }

  return (
    <View style={{ gap: 8 }}>
      {value.length > 0 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {value.map((item, idx) => (
            <View
              key={`${item}-${idx}`}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface0,
              }}
            >
              <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>{item}</Text>
              {!disabled ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${item}`}
                  onPress={() => onSave(value.filter((_, i) => i !== idx))}
                >
                  <Icon name="X" size={12} color={theme.colors.foregroundMuted} />
                </Pressable>
              ) : null}
            </View>
          ))}
        </View>
      ) : (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>Empty list</Text>
      )}

      {!disabled && choices?.length ? (
        <SettingsSelect
          label="Add entry"
          value=""
          options={[{ value: "", label: "Choose…" }, ...choices.map((item) => ({ value: `item:${item}`, label: item }))]}
          onValueChange={(choice) => { if (choice) onSave([...value, choice.slice("item:".length)]); }}
        />
      ) : !disabled ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <SafeCodeInput
            theme={theme}
            monospace
            value={draft}
            onChangeText={setDraft}
            placeholder="Add entry..."
            onSubmitEditing={append}
            style={{ flex: 1 }}
          />
          <Pressable
            accessibilityRole="button"
            disabled={!draft.trim()}
            onPress={append}
            style={{
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderRadius: 6,
              backgroundColor: draft.trim() ? theme.colors.accent : theme.colors.surface2,
            }}
          >
            <Text
              style={{
                color: draft.trim() ? theme.colors.accentForeground : theme.colors.foregroundMuted,
                fontSize: 12,
                fontWeight: "600",
              }}
            >
              Add
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

function UnionControl({
  theme,
  providerId,
  formatLabel,
  variants,
  path,
  value,
  disabled,
  editingScope,
  isEffectivePreview,
  localRootValues,
  effectiveRootValues,
  provenanceMap,
  markdownAgents,
  isMutating,
  onUpdatePath,
  onDeletePath,
}: {
  theme: PluginTheme;
  providerId: string;
  formatLabel: string;
  variants: readonly UiSchemaVariant[];
  path: readonly JsonPathSegment[];
  value: unknown;
  disabled: boolean;
  editingScope: ScopeKind;
  isEffectivePreview: boolean;
  localRootValues: Record<string, unknown>;
  effectiveRootValues: Record<string, unknown>;
  provenanceMap: Record<string, ProvenanceEntry>;
  markdownAgents: readonly { name: string; scope: "global" | "workspace"; filePath: string }[];
  isMutating: boolean;
  onUpdatePath: UpdateConfigPath;
  onDeletePath: (path: readonly JsonPathSegment[]) => void;
}) {
  const [selectedIdx, setSelectedIdx] = useState(() => guessMatchingVariantIndex(variants, value));

  useEffect(() => {
    if (value !== undefined) {
      setSelectedIdx(guessMatchingVariantIndex(variants, value));
    }
  }, [value, variants]);

  const activeVariant = variants[selectedIdx] ?? variants[0]!;

  return (
    <View style={{ gap: 8 }}>
      <SettingsSelect
        label="Value type"
        value={activeVariant.id}
        options={variants.map(({ id, label }) => ({ value: id, label }))}
        disabled={disabled}
        onValueChange={(id) => setSelectedIdx(variants.findIndex((variant) => variant.id === id))}
      />

      <SchemaNodeEditor
        key={activeVariant.id}
        theme={theme}
        providerId={providerId}
        formatLabel={formatLabel}
        node={activeVariant.node}
        path={path}
        editingScope={editingScope}
        isEffectivePreview={isEffectivePreview}
        localRootValues={localRootValues}
        effectiveRootValues={effectiveRootValues}
        provenanceMap={provenanceMap}
        markdownAgents={markdownAgents}
        isMutating={isMutating}
        onUpdatePath={onUpdatePath}
        onDeletePath={onDeletePath}
        hideHeader
      />
    </View>
  );
}

function CollapsibleObjectControl({
  theme,
  providerId,
  formatLabel,
  properties,
  searching,
  path,
  editingScope,
  isEffectivePreview,
  localRootValues,
  effectiveRootValues,
  provenanceMap,
  markdownAgents,
  isMutating,
  onUpdatePath,
  onDeletePath,
}: {
  theme: PluginTheme;
  providerId: string;
  formatLabel: string;
  properties: readonly UiSchemaNode[];
  searching: boolean;
  path: readonly JsonPathSegment[];
  editingScope: ScopeKind;
  isEffectivePreview: boolean;
  localRootValues: Record<string, unknown>;
  effectiveRootValues: Record<string, unknown>;
  provenanceMap: Record<string, ProvenanceEntry>;
  markdownAgents: readonly { name: string; scope: "global" | "workspace"; filePath: string }[];
  isMutating: boolean;
  onUpdatePath: UpdateConfigPath;
  onDeletePath: (path: readonly JsonPathSegment[]) => void;
}) {
  const [expanded, setExpanded] = useState(path.length > 1);

  return (
    <View style={{ gap: 8 }}>
      {!searching ? <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((e) => !e)}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingVertical: 4,
        }}
      >
        <Icon
          name={expanded ? "ChevronDown" : "ChevronRight"}
          size={15}
          color={theme.colors.accent}
        />
        <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>
          {expanded ? `Hide ${properties.length} sub-settings` : `Configure ${properties.length} sub-settings`}
        </Text>
      </Pressable> : null}

      {expanded || searching ? (
        <View style={{ paddingLeft: 8, borderLeftWidth: 2, borderLeftColor: theme.colors.border }}>
          {properties.map((child) => (
            <SchemaNodeEditor
              key={child.key}
              theme={theme}
              providerId={providerId}
              formatLabel={formatLabel}
              node={child}
              searching={searching}
              path={[...path, child.key]}
              editingScope={editingScope}
              isEffectivePreview={isEffectivePreview}
              localRootValues={localRootValues}
              effectiveRootValues={effectiveRootValues}
              provenanceMap={provenanceMap}
              markdownAgents={markdownAgents}
              isMutating={isMutating}
              onUpdatePath={onUpdatePath}
              onDeletePath={onDeletePath}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function RecordMapControl({
  theme,
  providerId,
  formatLabel,
  node,
  path,
  value,
  disabled,
  editingScope,
  isEffectivePreview,
  localRootValues,
  effectiveRootValues,
  provenanceMap,
  markdownAgents,
  isMutating,
  onUpdatePath,
  onDeletePath,
}: {
  theme: PluginTheme;
  providerId: string;
  formatLabel: string;
  node: UiSchemaNode;
  path: readonly JsonPathSegment[];
  value: unknown;
  disabled: boolean;
  editingScope: ScopeKind;
  isEffectivePreview: boolean;
  localRootValues: Record<string, unknown>;
  effectiveRootValues: Record<string, unknown>;
  provenanceMap: Record<string, ProvenanceEntry>;
  markdownAgents: readonly { name: string; scope: "global" | "workspace"; filePath: string }[];
  isMutating: boolean;
  onUpdatePath: UpdateConfigPath;
  onDeletePath: (path: readonly JsonPathSegment[]) => void;
}) {
  const rec =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const [newKey, setNewKey] = useState("");
  const entryId = getNewEntryId(newKey, rec);

  const keys = Object.keys(rec);
  const valSchema: UiSchemaNode = node.valueSchema ?? {
    key: "entry",
    title: "Value",
    description: "",
    section: node.section,
    kind: "string",
    widget: null,
    deprecated: false,
    required: false,
  };

  return (
    <View style={{ gap: 8 }}>
      {providerId === "gemini" && node.key === "mcpServers" && !isEffectivePreview ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          Each server replaces its inherited settings. Set the command or URL first, or enter the entire server as JSON.
        </Text>
      ) : null}
      {keys.length === 0 ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>No entries</Text>
      ) : (
        keys.map((k) => (
          <View
            key={k}
            style={{
              padding: 10,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface0,
              gap: 6,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "700" }}>{k}</Text>
              {!disabled && readAtPath(localRootValues, [...path, k]) !== undefined ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => onDeletePath([...path, k])}
                >
                  <Icon name="Trash2" size={14} color={theme.colors.statusDanger} />
                </Pressable>
              ) : null}
            </View>
            <SchemaNodeEditor
              theme={theme}
              providerId={providerId}
              formatLabel={formatLabel}
              node={{ ...valSchema, key: k, title: k }}
              path={[...path, k]}
              editingScope={editingScope}
              isEffectivePreview={isEffectivePreview}
              localRootValues={localRootValues}
              effectiveRootValues={effectiveRootValues}
              provenanceMap={provenanceMap}
              markdownAgents={markdownAgents}
              isMutating={isMutating}
              onUpdatePath={onUpdatePath}
              onDeletePath={onDeletePath}
              hideHeader
            />
          </View>
        ))
      )}

      {!isEffectivePreview && (!disabled || isMutating) ? (
        <View style={{ gap: 8 }}>
          <SafeCodeInput
            theme={theme}
            monospace
            editable={!disabled}
            value={newKey}
            onChangeText={setNewKey}
            placeholder="New entry key"
          />
          {entryId ? (
            <InlineJsonControl
              theme={theme}
              label={entryId}
              value={undefined}
              disabled={disabled}
              onSave={(value) => onUpdatePath([...path, entryId], value, {
                createOnly: true, onSuccess: () => setNewKey(""),
              })}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function InlineJsonControl({
  theme,
  label,
  value,
  disabled,
  onSave,
}: {
  theme: PluginTheme;
  label: string;
  value: unknown;
  disabled: boolean;
  onSave: (parsed: unknown) => void;
}) {
  const formatted = value !== undefined ? JSON.stringify(value, null, 2) : "";
  const [draft, setDraft] = useState(formatted);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setDraft(formatted);
    setErr(null);
  }, [formatted]);

  const dirty = draft !== formatted && draft.trim().length > 0;

  return (
    <View style={{ gap: 6 }}>
      <SafeCodeInput
        theme={theme}
        monospace
        multiline
        editable={!disabled}
        value={draft}
        onChangeText={(t) => {
          setDraft(t);
          setErr(null);
        }}
        accessibilityLabel={`${label} JSON`}
        placeholder="JSON value..."
        style={{ minHeight: 72, textAlignVertical: "top" }}
      />
      {err ? <Text style={{ color: theme.colors.statusDanger, fontSize: 11 }}>{err}</Text> : null}
      {!disabled && dirty ? (
        <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              try {
                const parsed = JSON.parse(draft);
                setErr(null);
                onSave(parsed);
              } catch (e) {
                setErr(e instanceof Error ? e.message : "Invalid JSON");
              }
            }}
            style={{
              paddingHorizontal: 12,
              paddingVertical: 7,
              borderRadius: 6,
              backgroundColor: theme.colors.accent,
            }}
          >
            <Text style={{ color: theme.colors.accentForeground, fontSize: 12, fontWeight: "600" }}>
              Save JSON
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}
