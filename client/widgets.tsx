import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, SettingsAction, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Pressable, Switch, Text, View } from "react-native";
import { getNewEntryId, MASKED_SECRET, type JsonPathSegment, type UpdateConfigPath } from "../shared/contracts";
import { SafeCodeInput } from "./code-input";

type SecretMode = "env" | "file" | "raw";

function parseCommand(raw: string): string[] | null {
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string")
      ? value : null;
  } catch {
    return null;
  }
}

function parseSecretValue(raw: string): { mode: SecretMode; payload: string } {
  const trimmed = raw.trim();
  const envMatch = /^\{env:([^}]+)\}$/.exec(trimmed);
  if (envMatch) {
    return { mode: "env", payload: envMatch[1] ?? "" };
  }
  const fileMatch = /^\{file:([^}]+)\}$/.exec(trimmed);
  if (fileMatch) {
    return { mode: "file", payload: fileMatch[1] ?? "" };
  }
  if (trimmed.length === 0 || trimmed === MASKED_SECRET) {
    return { mode: "env", payload: "" };
  }
  return { mode: "raw", payload: raw };
}

function buildSecretString(mode: SecretMode, payload: string): string {
  const clean = payload.trim();
  if (!clean) return "";
  if (mode === "env") return `{env:${clean}}`;
  if (mode === "file") return `{file:${clean}}`;
  return payload;
}

function CommitTextInput({
  theme,
  value,
  placeholder,
  monospace = false,
  keyboardType,
  disabled,
  onCommit,
}: {
  theme: PluginTheme;
  value: string;
  placeholder?: string;
  monospace?: boolean;
  keyboardType?: "default" | "numeric";
  disabled?: boolean;
  onCommit: (next: string) => void | string;
}) {
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState<string>();
  useEffect(() => { setDraft(value); setError(undefined); }, [value]);
  const dirty = draft !== value;

  function commit() {
    if (!disabled && dirty) setError(onCommit(draft) || undefined);
  }

  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
      <SafeCodeInput
        theme={theme}
        monospace={monospace}
        keyboardType={keyboardType}
        editable={!disabled}
        value={draft}
        onChangeText={(text) => { setDraft(text); setError(undefined); }}
        onSubmitEditing={commit}
        placeholder={placeholder}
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
      {error ? <Text accessibilityRole="alert" style={{ width: "100%", color: theme.colors.statusDanger, fontSize: 12 }}>{error}</Text> : null}
    </View>
  );
}

export function SecretValueControl({
  theme,
  providerId = "opencode",
  formatLabel = "JSONC",
  value,
  disabled,
  onSave,
}: {
  theme: PluginTheme;
  providerId?: string;
  formatLabel?: string;
  value: unknown;
  disabled?: boolean;
  onSave: (next: string) => void;
}) {
  const supportsOpenCodeSubstitution = providerId === "opencode";
  const currentStr = typeof value === "string" ? value : "";
  const parsed = supportsOpenCodeSubstitution
    ? parseSecretValue(currentStr)
    : { mode: "raw" as const, payload: currentStr === MASKED_SECRET ? "" : currentStr };
  const [mode, setMode] = useState<SecretMode>(parsed.mode);
  const [payload, setPayload] = useState<string>(parsed.payload);
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    const str = typeof value === "string" ? value : "";
    const next = supportsOpenCodeSubstitution
      ? parseSecretValue(str)
      : { mode: "raw" as const, payload: str === MASKED_SECRET ? "" : str };
    setMode(next.mode);
    setPayload(next.payload);
  }, [value, supportsOpenCodeSubstitution]);

  const effectiveMode: SecretMode = supportsOpenCodeSubstitution ? mode : "raw";
  const previewValue = buildSecretString(effectiveMode, payload);
  const dirty = previewValue !== currentStr && previewValue.length > 0;

  return (
    <View style={{ gap: 8 }}>
      {currentStr === MASKED_SECRET ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
          Existing value hidden. Enter a replacement or open Raw {formatLabel} to view it.
        </Text>
      ) : null}
      {supportsOpenCodeSubstitution ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {(
            [
              { id: "env", label: "Env Var ({env:...})" },
              { id: "file", label: "File ({file:...})" },
              { id: "raw", label: "Raw Value" },
            ] as const
          ).map((tab) => {
            const active = effectiveMode === tab.id;
            return (
              <Pressable
                key={tab.id}
                accessibilityRole="button"
                disabled={disabled}
                onPress={() => setMode(tab.id)}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: active ? theme.colors.accent : theme.colors.border,
                  backgroundColor: active ? theme.colors.accent + "20" : theme.colors.surface0,
                }}
              >
                <Text
                  style={{
                    color: active ? theme.colors.accent : theme.colors.foregroundMuted,
                    fontSize: 12,
                    fontWeight: active ? "600" : "400",
                  }}
                >
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <SafeCodeInput
          theme={theme}
          monospace
          editable={!disabled}
          secureTextEntry={effectiveMode === "raw" && !revealed}
          value={payload}
          onChangeText={setPayload}
          placeholder={
            effectiveMode === "env"
              ? "OPENAI_API_KEY"
              : effectiveMode === "file"
                ? "~/.secrets/api-key"
                : supportsOpenCodeSubstitution
                  ? "Paste token (prefer Env Var instead)"
                  : "Enter secret value"
          }
          style={{ flex: 1 }}
        />

        {effectiveMode === "raw" ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={revealed ? "Hide secret" : "Reveal secret"}
            onPress={() => setRevealed((r) => !r)}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 8,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
            }}
          >
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
              {revealed ? "Hide" : "Show"}
            </Text>
          </Pressable>
        ) : null}

        {!disabled ? (
          <Pressable
            accessibilityRole="button"
            disabled={!dirty}
            onPress={() => onSave(previewValue)}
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
              Apply
            </Text>
          </Pressable>
        ) : null}
      </View>

      {effectiveMode === "raw" ? (
        <Text style={{ color: theme.colors.statusWarning, fontSize: 11 }}>
          {supportsOpenCodeSubstitution
            ? "Plaintext secrets are stored directly in the config file. Prefer {env:VAR_NAME} or {file:...}."
            : "Plaintext secrets are stored directly in the config file. Prefer environment variables where supported."}
        </Text>
      ) : (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
          Writes substitution syntax: {previewValue || (effectiveMode === "env" ? "{env:VAR_NAME}" : "{file:~/.secrets/key}")}
        </Text>
      )}
    </View>
  );
}

export function ModelFieldWidget({
  theme,
  value,
  modelIds,
  disabled,
  onSave,
}: {
  theme: PluginTheme;
  value: unknown;
  disabled?: boolean;
  onSave: (next: unknown) => void;
  modelIds: readonly string[];
}) {
  const isObj = typeof value === "object" && value !== null && !Array.isArray(value);
  const [entryMode, setEntryMode] = useState<"catalog" | "custom" | "structured">();
  const modelMode = entryMode ?? (isObj ? "structured"
    : modelIds.length > 0 && (typeof value !== "string" || modelIds.includes(value)) ? "catalog" : "custom");
  const [shortVal, setShortVal] = useState<string>(typeof value === "string" ? value : "");
  const [providerID, setProviderID] = useState<string>(
    isObj && typeof (value as Record<string, unknown>).providerID === "string"
      ? String((value as Record<string, unknown>).providerID)
      : "",
  );
  const [modelName, setModelName] = useState<string>(
    isObj && typeof (value as Record<string, unknown>).model === "string"
      ? String((value as Record<string, unknown>).model)
      : "",
  );
  const [variant, setVariant] = useState<string>(
    isObj && typeof (value as Record<string, unknown>).variant === "string"
      ? String((value as Record<string, unknown>).variant)
      : "",
  );

  useEffect(() => {
    const nextIsObj = typeof value === "object" && value !== null && !Array.isArray(value);
    setEntryMode(undefined);
    if (typeof value === "string") {
      setShortVal(value);
    } else if (nextIsObj) {
      const rec = value as Record<string, unknown>;
      setProviderID(typeof rec.providerID === "string" ? rec.providerID : "");
      setModelName(typeof rec.model === "string" ? rec.model : "");
      setVariant(typeof rec.variant === "string" ? rec.variant : "");
    } else {
      setShortVal("");
      setProviderID("");
      setModelName("");
      setVariant("");
    }
  }, [value]);

  return (
    <View style={{ gap: 8 }}>
      <SettingsSelect<typeof modelMode>
        label="Model source"
        value={modelMode}
        options={[
          ...(modelIds.length ? [{ value: "catalog" as const, label: "Configured models" }] : []),
          { value: "custom", label: "Custom model ID" },
          { value: "structured", label: "Provider, model, and variant" },
        ]}
        disabled={disabled}
        onValueChange={setEntryMode}
      />

      {modelMode === "catalog" ? (
        <SettingsSelect
          label="Configured model"
          value={typeof value === "string" && modelIds.includes(value) ? `model:${value}` : ""}
          options={[
            { value: "", label: "Choose…" },
            ...modelIds.map((id) => ({ value: `model:${id}`, label: id })),
          ]}
          disabled={disabled}
          onValueChange={(id) => { if (id) onSave(id.slice("model:".length)); }}
        />
      ) : modelMode === "custom" ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <SafeCodeInput
            theme={theme}
            monospace
            editable={!disabled}
            value={shortVal}
            onChangeText={setShortVal}
            placeholder="anthropic/claude-sonnet-4-5"
            style={{ flex: 1 }}
          />
          {!disabled ? (
            <Pressable
              accessibilityRole="button"
              disabled={!shortVal.trim() || shortVal.trim() === value}
              onPress={() => onSave(shortVal.trim())}
              style={{
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderRadius: 6,
                backgroundColor:
                  shortVal.trim() && shortVal.trim() !== value
                    ? theme.colors.accent
                    : theme.colors.surface2,
              }}
            >
              <Text
                style={{
                  color:
                    shortVal.trim() && shortVal.trim() !== value
                      ? theme.colors.accentForeground
                      : theme.colors.foregroundMuted,
                  fontSize: 12,
                  fontWeight: "600",
                }}
              >
                Save
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : (
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <SafeCodeInput
              theme={theme}
              monospace
              editable={!disabled}
              value={providerID}
              onChangeText={setProviderID}
              placeholder="providerID (e.g. anthropic)"
              style={{ flex: 1, minWidth: 140 }}
            />
            <SafeCodeInput
              theme={theme}
              monospace
              editable={!disabled}
              value={modelName}
              onChangeText={setModelName}
              placeholder="model (e.g. claude-sonnet-4-5)"
              style={{ flex: 1, minWidth: 170 }}
            />
            <SafeCodeInput
              theme={theme}
              monospace
              editable={!disabled}
              value={variant}
              onChangeText={setVariant}
              placeholder="variant (optional, e.g. high)"
              style={{ flex: 1, minWidth: 130 }}
            />
          </View>
          {!disabled ? (
            <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
              <Pressable
                accessibilityRole="button"
                disabled={!providerID.trim() || !modelName.trim()}
                onPress={() => {
                  const next: Record<string, string> = {
                    providerID: providerID.trim(),
                    model: modelName.trim(),
                  };
                  if (variant.trim()) {
                    next.variant = variant.trim();
                  }
                  onSave(next);
                }}
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 6,
                  backgroundColor:
                    providerID.trim() && modelName.trim()
                      ? theme.colors.accent
                      : theme.colors.surface2,
                }}
              >
                <Text
                  style={{
                    color:
                      providerID.trim() && modelName.trim()
                        ? theme.colors.accentForeground
                        : theme.colors.foregroundMuted,
                    fontSize: 12,
                    fontWeight: "600",
                  }}
                >
                  Save Model Object
                </Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      )}
    </View>
  );
}

interface PermissionRuleItem {
  action: string;
  resource: string;
  effect: "allow" | "ask" | "deny";
}

const ACTION_PRESETS = ["bash", "edit", "read", "webfetch", "mcp", "*"];
const EFFECT_OPTIONS = [
  { value: "ask", label: "Ask" },
  { value: "allow", label: "Allow" },
  { value: "deny", label: "Deny" },
] as const;

export function PermissionsV2Widget({
  theme,
  value,
  disabled,
  onSave,
}: {
  theme: PluginTheme;
  value: unknown;
  disabled?: boolean;
  onSave: (next: PermissionRuleItem[]) => void;
}) {
  const rules: PermissionRuleItem[] = Array.isArray(value)
    ? value
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
        .map((item) => ({
          action: typeof item.action === "string" ? item.action : "*",
          resource: typeof item.resource === "string" ? item.resource : "*",
          effect:
            item.effect === "allow" || item.effect === "deny" || item.effect === "ask"
              ? item.effect
              : "ask",
        }))
    : [];

  const [actionChoice, setActionChoice] = useState("bash");
  const [customAction, setCustomAction] = useState("");
  const [resourceMode, setResourceMode] = useState<"any" | "pattern">("any");
  const [resourcePattern, setResourcePattern] = useState("");
  const newAction = actionChoice === "custom" ? customAction.trim() : actionChoice;
  const newResource = resourceMode === "pattern" ? resourcePattern.trim() : "*";
  const [newEffect, setNewEffect] = useState<"allow" | "ask" | "deny">("ask");

  return (
    <View style={{ gap: 10 }}>
      {rules.length === 0 ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          No custom permission rules defined in this scope.
        </Text>
      ) : (
        <View style={{ gap: 6 }}>
          {rules.map((rule, idx) => (
            <View
              key={`${rule.action}-${rule.resource}-${idx}`}
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: 8,
                padding: 10,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface0,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, flex: 1 }}>
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>#{idx + 1}</Text>
                <View
                  style={{
                    paddingHorizontal: 7,
                    paddingVertical: 2,
                    borderRadius: 4,
                    backgroundColor: theme.colors.surface2,
                  }}
                >
                  <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                    {rule.action}
                  </Text>
                </View>
                <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>{rule.resource}</Text>
              </View>

              <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 4 }}>
                <SettingsSelect
                  label={`Rule ${idx + 1} decision`}
                  value={rule.effect}
                  options={EFFECT_OPTIONS}
                  disabled={disabled}
                  onValueChange={(effect) => {
                    const copy = [...rules];
                    copy[idx] = { ...rule, effect };
                    onSave(copy);
                  }}
                />

                {!disabled ? (
                  <>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Move rule up"
                      disabled={idx === 0}
                      onPress={() => {
                        if (idx === 0) return;
                        const copy = [...rules];
                        const prev = copy[idx - 1]!;
                        copy[idx - 1] = copy[idx]!;
                        copy[idx] = prev;
                        onSave(copy);
                      }}
                      style={{ padding: 4, opacity: idx === 0 ? 0.35 : 1 }}
                    >
                      <Icon name="ChevronUp" size={14} color={theme.colors.foregroundMuted} />
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Move rule down"
                      disabled={idx === rules.length - 1}
                      onPress={() => {
                        if (idx >= rules.length - 1) return;
                        const copy = [...rules];
                        const nxt = copy[idx + 1]!;
                        copy[idx + 1] = copy[idx]!;
                        copy[idx] = nxt;
                        onSave(copy);
                      }}
                      style={{ padding: 4, opacity: idx === rules.length - 1 ? 0.35 : 1 }}
                    >
                      <Icon name="ChevronDown" size={14} color={theme.colors.foregroundMuted} />
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Delete rule"
                      onPress={() => {
                        const copy = rules.filter((_, i) => i !== idx);
                        onSave(copy);
                      }}
                      style={{ padding: 4 }}
                    >
                      <Icon name="Trash2" size={14} color={theme.colors.statusDanger} />
                    </Pressable>
                  </>
                ) : null}
              </View>
            </View>
          ))}
        </View>
      )}

      {!disabled ? (
        <View
          style={{
            padding: 10,
            borderRadius: 6,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
            gap: 8,
          }}
        >
          <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
            Add Permission Rule
          </Text>
          <SettingsSelect
            label="Action"
            value={actionChoice}
            options={[
              ...ACTION_PRESETS.map((value) => ({ value, label: value === "*" ? "Any action" : value })),
              { value: "custom", label: "Custom action" },
            ]}
            onValueChange={setActionChoice}
          />
          {actionChoice === "custom" ? (
            <SafeCodeInput theme={theme} monospace value={customAction} onChangeText={setCustomAction} placeholder="Custom action" />
          ) : null}
          <SettingsSelect<typeof resourceMode>
            label="Match"
            value={resourceMode}
            options={[{ value: "any", label: "Any resource" }, { value: "pattern", label: "Custom pattern" }]}
            onValueChange={setResourceMode}
          />
          {resourceMode === "pattern" ? (
            <SafeCodeInput theme={theme} monospace value={resourcePattern} onChangeText={setResourcePattern} placeholder="Pattern, e.g. git *" />
          ) : null}
          <SettingsSelect<PermissionRuleItem["effect"]> label="Decision" value={newEffect} options={EFFECT_OPTIONS} onValueChange={setNewEffect} />
          <SettingsAction label="Add this permission rule" actionLabel="Add rule" disabled={!newAction || !newResource}
            onPress={() => onSave([...rules, { action: newAction, resource: newResource, effect: newEffect }])}
          />
        </View>
      ) : null}
    </View>
  );
}

const V1_TOOLS = [
  "read",
  "edit",
  "bash",
  "glob",
  "grep",
  "list",
  "task",
  "webfetch",
  "websearch",
  "external_directory",
] as const;

export function PermissionV1Widget({
  theme,
  value,
  disabled,
  onUpdatePath,
  onDeletePath,
  basePath,
}: {
  theme: PluginTheme;
  value: unknown;
  disabled?: boolean;
  basePath: readonly JsonPathSegment[];
  onUpdatePath: UpdateConfigPath;
  onDeletePath: (path: readonly JsonPathSegment[]) => void;
}) {
  const obj =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};

  return (
    <View style={{ gap: 6 }}>
      {V1_TOOLS.map((tool) => {
        const current = obj[tool];
        const isComplex = typeof current === "object" && current !== null;
        return (
          <View
            key={tool}
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingVertical: 6,
              paddingHorizontal: 10,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface0,
            }}
          >
            <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
              {tool}
            </Text>
            {isComplex ? (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                Pattern map (edit in Raw JSONC)
              </Text>
            ) : (
              <View style={{ flexDirection: "row", gap: 4 }}>
                {(["unset", "allow", "ask", "deny"] as const).map((choice) => {
                  const active = choice === "unset" ? current === undefined : current === choice;
                  return (
                    <Pressable
                      key={choice}
                      accessibilityRole="button"
                      disabled={disabled}
                      onPress={() => {
                        if (choice === "unset") {
                          onDeletePath([...basePath, tool]);
                        } else {
                          onUpdatePath([...basePath, tool], choice);
                        }
                      }}
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: active ? theme.colors.accent : theme.colors.border,
                        backgroundColor: active ? theme.colors.accent + "22" : "transparent",
                      }}
                    >
                      <Text
                        style={{
                          color: active ? theme.colors.accent : theme.colors.foregroundMuted,
                          fontSize: 11,
                          fontWeight: active ? "600" : "400",
                        }}
                      >
                        {choice}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            )}
          </View>
        );
      })}
    </View>
  );
}

function KeyValueSecretList({
  theme,
  label,
  entries,
  disabled,
  treatAllAsSecret,
  basePath,
  onUpdatePath,
  onDeletePath,
}: {
  theme: PluginTheme;
  label: string;
  entries: Record<string, string>;
  disabled?: boolean;
  treatAllAsSecret?: boolean;
  basePath: readonly JsonPathSegment[];
  onUpdatePath: UpdateConfigPath;
  onDeletePath: (path: readonly JsonPathSegment[]) => void;
}) {
  const [newKey, setNewKey] = useState("");
  const [newVal, setNewVal] = useState("");
  const entryId = getNewEntryId(newKey, entries);
  const entryValue = newVal.trim();
  const canAdd = Boolean(entryId && entryValue);

  const keys = Object.keys(entries);

  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
        {label}
      </Text>
      {keys.map((k) => {
        const v = entries[k] ?? "";
        const isSecret =
          treatAllAsSecret || v === MASKED_SECRET || /(key|token|secret|password|auth)/i.test(k);
        return (
          <View
            key={k}
            style={{
              padding: 8,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface0,
              gap: 6,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                {k}
              </Text>
              {!disabled ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => onDeletePath([...basePath, k])}
                >
                  <Icon name="Trash2" size={14} color={theme.colors.statusDanger} />
                </Pressable>
              ) : null}
            </View>
            {isSecret ? (
              <SecretValueControl
                theme={theme}
                providerId="opencode"
                formatLabel="JSONC"
                value={v}
                disabled={disabled}
                onSave={(updated) => onUpdatePath([...basePath, k], updated)}
              />
            ) : (
              <CommitTextInput
                theme={theme}
                monospace
                disabled={disabled}
                value={v}
                onCommit={(txt) => onUpdatePath([...basePath, k], txt)}
              />
            )}
          </View>
        );
      })}

      {!disabled ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
          <SafeCodeInput
            theme={theme}
            monospace
            value={newKey}
            onChangeText={setNewKey}
            placeholder="Header / Env key"
            style={{ flex: 1, minWidth: 120 }}
          />
          <SafeCodeInput
            theme={theme}
            monospace
            value={newVal}
            onChangeText={setNewVal}
            placeholder="{env:API_TOKEN} or value"
            style={{ flex: 2, minWidth: 160 }}
          />
          <Pressable
            accessibilityRole="button"
            disabled={!canAdd}
            onPress={() => {
              if (!entryId || !entryValue) return;
              onUpdatePath([...basePath, entryId], entryValue, { createOnly: true, onSuccess: () => {
                setNewKey((current) => current === newKey ? "" : current);
                setNewVal((current) => current === newVal ? "" : current);
              } });
            }}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 8,
              borderRadius: 6,
              backgroundColor:
                canAdd ? theme.colors.accent : theme.colors.surface2,
            }}
          >
            <Text
              style={{
                color:
                  canAdd ? theme.colors.accentForeground : theme.colors.foregroundMuted,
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

export function McpServersWidget({
  theme,
  value,
  disabled,
  onUpdatePath,
  onDeletePath,
}: {
  theme: PluginTheme;
  value: unknown;
  disabled?: boolean;
  onUpdatePath: UpdateConfigPath;
  onDeletePath: (path: readonly JsonPathSegment[]) => void;
}) {
  const mcpObj =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const serversObj =
    mcpObj.servers && typeof mcpObj.servers === "object" && !Array.isArray(mcpObj.servers)
      ? (mcpObj.servers as Record<string, Record<string, unknown>>)
      : {};

  const [newName, setNewName] = useState("");
  const [newType, setNewType] = useState<"local" | "remote">("local");
  const [newCommandOrUrl, setNewCommandOrUrl] = useState("");
  const [expandedServer, setExpandedServer] = useState<string | null>(null);

  const serverNames = Object.keys(serversObj);
  const newServerId = getNewEntryId(newName, serversObj);
  const serverAddress = newCommandOrUrl.trim();
  const newCommand = newType === "local" ? parseCommand(newCommandOrUrl) : null;
  const canAddServer = Boolean(newServerId && (newType === "local" ? newCommand : serverAddress));

  return (
    <View style={{ gap: 10 }}>
      {serverNames.length === 0 ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          No MCP servers configured in this scope.
        </Text>
      ) : (
        serverNames.map((srvName) => {
          const srv = serversObj[srvName] ?? {};
          const srvType = srv.type === "remote" ? "remote" : "local";
          const isDisabled = Boolean(srv.disabled);
          const isOpen = expandedServer === srvName;
          const cmdArr = Array.isArray(srv.command) ? srv.command : [];
          const urlStr = typeof srv.url === "string" ? srv.url : "";
          const envMap =
            srv.environment && typeof srv.environment === "object"
              ? (srv.environment as Record<string, string>)
              : {};
          const headersMap =
            srv.headers && typeof srv.headers === "object"
              ? (srv.headers as Record<string, string>)
              : {};

          return (
            <View
              key={srvName}
              style={{
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface0,
                padding: 10,
                gap: 8,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setExpandedServer(isOpen ? null : srvName)}
                  style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}
                >
                  <Icon
                    name={isOpen ? "ChevronDown" : "ChevronRight"}
                    size={15}
                    color={theme.colors.foregroundMuted}
                  />
                  <Text style={{ color: theme.colors.foreground, fontWeight: "700", fontSize: 13 }}>
                    {srvName}
                  </Text>
                  <View
                    style={{
                      paddingHorizontal: 6,
                      paddingVertical: 2,
                      borderRadius: 4,
                      backgroundColor: theme.colors.surface2,
                    }}
                  >
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                      {srvType}
                    </Text>
                  </View>
                </Pressable>

                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                    {isDisabled ? "Disabled" : "Enabled"}
                  </Text>
                  <Switch
                    disabled={disabled}
                    value={!isDisabled}
                    onValueChange={(enabled) =>
                      onUpdatePath(["mcp", "servers", srvName, "disabled"], !enabled)
                    }
                  />
                  {!disabled ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Remove MCP server ${srvName}`}
                      onPress={() => onDeletePath(["mcp", "servers", srvName])}
                    >
                      <Icon name="Trash2" size={15} color={theme.colors.statusDanger} />
                    </Pressable>
                  ) : null}
                </View>
              </View>

              <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                {srvType === "local" ? cmdArr.join(" ") : urlStr}
              </Text>

              {isOpen ? (
                <View style={{ gap: 8, paddingTop: 6, borderTopWidth: 1, borderTopColor: theme.colors.border }}>
                  {srvType === "local" ? (
                    <>
                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                        Command & Args (JSON array of strings)
                      </Text>
                      <CommitTextInput
                        theme={theme}
                        monospace
                        disabled={disabled}
                        value={JSON.stringify(cmdArr)}
                        onCommit={(txt) => {
                          const command = parseCommand(txt);
                          if (!command) return "Enter a non-empty JSON array containing only strings.";
                          onUpdatePath(["mcp", "servers", srvName, "command"], command);
                        }}
                      />
                      <KeyValueSecretList
                        theme={theme}
                        label="Environment Variables"
                        entries={envMap}
                        disabled={disabled}
                        basePath={["mcp", "servers", srvName, "environment"]}
                        onUpdatePath={onUpdatePath}
                        onDeletePath={onDeletePath}
                      />
                    </>
                  ) : (
                    <>
                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                        Remote MCP URL
                      </Text>
                      <CommitTextInput
                        theme={theme}
                        monospace
                        disabled={disabled}
                        value={urlStr}
                        onCommit={(txt) => {
                          const nextUrl = txt.trim();
                          if (nextUrl) {
                            onUpdatePath(["mcp", "servers", srvName, "url"], nextUrl);
                          }
                        }}
                      />
                      <KeyValueSecretList
                        theme={theme}
                        label="HTTP Headers"
                        entries={headersMap}
                        disabled={disabled}
                        treatAllAsSecret
                        basePath={["mcp", "servers", srvName, "headers"]}
                        onUpdatePath={onUpdatePath}
                        onDeletePath={onDeletePath}
                      />
                    </>
                  )}
                </View>
              ) : null}
            </View>
          );
        })
      )}

      {!disabled ? (
        <View
          style={{
            padding: 10,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
            gap: 8,
          }}
        >
          <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
            Add MCP Server
          </Text>
          <SettingsSelect
            label="Connection"
            value={newType}
            options={[{ value: "local", label: "Local (stdio)" }, { value: "remote", label: "Remote (HTTP / SSE)" }]}
            onValueChange={(type) => { setNewType(type); setNewCommandOrUrl(""); }}
          />
          {newType === "local" ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
              Command & Args: enter a JSON array of strings, one item per argument.
            </Text>
          ) : null}
          {newType === "local" && newCommandOrUrl && !newCommand ? (
            <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
              Enter a non-empty JSON array containing only strings.
            </Text>
          ) : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <SafeCodeInput
              theme={theme}
              monospace
              value={newName}
              onChangeText={setNewName}
              placeholder="Server ID (e.g. context7)"
              style={{ flex: 1, minWidth: 130 }}
            />
            <SafeCodeInput
              theme={theme}
              monospace
              value={newCommandOrUrl}
              onChangeText={setNewCommandOrUrl}
              placeholder={
                newType === "local"
                  ? '["npx", "-y", "@upstash/context7-mcp"]'
                  : "https://mcp.example.com/sse"
              }
              style={{ flex: 2, minWidth: 200 }}
            />
            <Pressable
              accessibilityRole="button"
              disabled={!canAddServer}
              onPress={() => {
                if (!newServerId || (newType === "local" ? !newCommand : !serverAddress)) return;
                const payload =
                  newType === "local"
                    ? { type: "local", command: newCommand }
                    : { type: "remote", url: serverAddress };
                onUpdatePath(["mcp", "servers", newServerId], payload, { createOnly: true, onSuccess: () => {
                  setNewName((current) => current === newName ? "" : current);
                  setNewCommandOrUrl((current) => current === newCommandOrUrl ? "" : current);
                  setExpandedServer(newServerId);
                } });
              }}
              style={{
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderRadius: 6,
                backgroundColor:
                  canAddServer ? theme.colors.accent : theme.colors.surface2,
              }}
            >
              <Text
                style={{
                  color:
                    canAddServer ? theme.colors.accentForeground : theme.colors.foregroundMuted,
                  fontSize: 12,
                  fontWeight: "600",
                }}
              >
                {!newServerId && newName.trim() ? "ID already exists" : "Add Server"}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}
    </View>
  );
}

export function ProvidersMapWidget({
  theme,
  value,
  disabled,
  onUpdatePath,
  onDeletePath,
}: {
  theme: PluginTheme;
  value: unknown;
  disabled?: boolean;
  onUpdatePath: UpdateConfigPath;
  onDeletePath: (path: readonly JsonPathSegment[]) => void;
}) {
  const providersObj =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, Record<string, unknown>>)
      : {};
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [newProviderId, setNewProviderId] = useState("");
  const availableId = getNewEntryId(newProviderId, providersObj);

  const ids = Object.keys(providersObj);

  return (
    <View style={{ gap: 10 }}>
      {ids.length === 0 ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          No custom provider definitions in this scope.
        </Text>
      ) : (
        ids.map((id) => {
          const entry = providersObj[id] ?? {};
          const isOpen = selectedId === id;
          const settings =
            entry.settings && typeof entry.settings === "object"
              ? (entry.settings as Record<string, unknown>)
              : {};
          const headers =
            entry.headers && typeof entry.headers === "object"
              ? (entry.headers as Record<string, string>)
              : {};
          const envArr = Array.isArray(entry.env) ? entry.env.map(String) : [];

          return (
            <View
              key={id}
              style={{
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface0,
                padding: 10,
                gap: 8,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setSelectedId(isOpen ? null : id)}
                  style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}
                >
                  <Icon
                    name={isOpen ? "ChevronDown" : "ChevronRight"}
                    size={15}
                    color={theme.colors.foregroundMuted}
                  />
                  <Text style={{ color: theme.colors.foreground, fontWeight: "700", fontSize: 13 }}>
                    {typeof entry.name === "string" && entry.name ? `${entry.name} (${id})` : id}
                  </Text>
                </Pressable>
                {!disabled ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => onDeletePath(["providers", id])}
                  >
                    <Icon name="Trash2" size={15} color={theme.colors.statusDanger} />
                  </Pressable>
                ) : null}
              </View>

              {isOpen ? (
                <View style={{ gap: 8, paddingTop: 6, borderTopWidth: 1, borderTopColor: theme.colors.border }}>
                  <View style={{ gap: 4 }}>
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>Display Name</Text>
                    <CommitTextInput
                      theme={theme}
                      disabled={disabled}
                      value={typeof entry.name === "string" ? entry.name : ""}
                      placeholder="OpenRouter / Custom Gateway"
                      onCommit={(txt) => {
                        const v = txt.trim();
                        if (v) onUpdatePath(["providers", id, "name"], v);
                      }}
                    />
                  </View>

                  <View style={{ gap: 4 }}>
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                      AI SDK Package (optional)
                    </Text>
                    <CommitTextInput
                      theme={theme}
                      monospace
                      disabled={disabled}
                      value={typeof entry.package === "string" ? entry.package : ""}
                      placeholder="@ai-sdk/openai-compatible"
                      onCommit={(txt) => {
                        const v = txt.trim();
                        if (v) onUpdatePath(["providers", id, "package"], v);
                      }}
                    />
                  </View>

                  <View style={{ gap: 4 }}>
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                      Base URL (settings.baseURL)
                    </Text>
                    <CommitTextInput
                      theme={theme}
                      monospace
                      disabled={disabled}
                      value={typeof settings.baseURL === "string" ? settings.baseURL : ""}
                      placeholder="https://openrouter.ai/api/v1"
                      onCommit={(txt) => {
                        const v = txt.trim();
                        if (v) onUpdatePath(["providers", id, "settings", "baseURL"], v);
                        else onDeletePath(["providers", id, "settings", "baseURL"]);
                      }}
                    />
                  </View>

                  <View style={{ gap: 4 }}>
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                      API Key Env Variable Names (comma-separated, e.g. OPENROUTER_API_KEY)
                    </Text>
                    <CommitTextInput
                      theme={theme}
                      monospace
                      disabled={disabled}
                      value={envArr.join(", ")}
                      placeholder="OPENROUTER_API_KEY"
                      onCommit={(txt) => {
                        const items = txt
                          .split(",")
                          .map((s) => s.trim())
                          .filter(Boolean);
                        onUpdatePath(["providers", id, "env"], items);
                      }}
                    />
                  </View>

                  <KeyValueSecretList
                    theme={theme}
                    label="Custom HTTP Headers"
                    entries={headers}
                    disabled={disabled}
                    treatAllAsSecret
                    basePath={["providers", id, "headers"]}
                    onUpdatePath={onUpdatePath}
                    onDeletePath={onDeletePath}
                  />
                </View>
              ) : null}
            </View>
          );
        })
      )}

      {!disabled ? (
        <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
          <SafeCodeInput
            theme={theme}
            monospace
            value={newProviderId}
            onChangeText={setNewProviderId}
            placeholder="New provider ID (e.g. openrouter)"
            style={{ flex: 1 }}
          />
          <Pressable
            accessibilityRole="button"
            disabled={!availableId}
            onPress={() => {
              if (!availableId) return;
              onUpdatePath(["providers", availableId], { name: availableId }, { createOnly: true, onSuccess: () => {
                setNewProviderId((current) => current === newProviderId ? "" : current);
                setSelectedId(availableId);
              } });
            }}
            style={{
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderRadius: 6,
              backgroundColor: availableId ? theme.colors.accent : theme.colors.surface2,
            }}
          >
            <Text
              style={{
                color: availableId ? theme.colors.accentForeground : theme.colors.foregroundMuted,
                fontSize: 12,
                fontWeight: "600",
              }}
            >
              {!availableId && newProviderId.trim() ? "ID already exists" : "Add Provider"}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

export function AgentsMapWidget({
  theme,
  value,
  markdownAgents,
  modelIds,
  disabled,
  onUpdatePath,
  onDeletePath,
}: {
  theme: PluginTheme;
  value: unknown;
  markdownAgents: readonly { name: string; scope: "global" | "workspace"; filePath: string }[];
  modelIds: readonly string[];
  disabled?: boolean;
  onUpdatePath: UpdateConfigPath;
  onDeletePath: (path: readonly JsonPathSegment[]) => void;
}) {
  const agentsObj =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, Record<string, unknown>>)
      : {};
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [newAgentId, setNewAgentId] = useState("");
  const availableId = getNewEntryId(newAgentId, agentsObj);

  const ids = Object.keys(agentsObj);

  return (
    <View style={{ gap: 10 }}>
      {markdownAgents.length > 0 ? (
        <View
          style={{
            padding: 10,
            borderRadius: 6,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
            gap: 4,
          }}
        >
          <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
            Markdown Agents Discovered ({markdownAgents.length})
          </Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
            Edit prompts in Customizations → Custom agents. OpenCode merges these files with matching JSONC overrides:
          </Text>
          {markdownAgents.map((md) => (
            <Text key={md.filePath} style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
              • {md.name} ({md.scope}): {md.filePath}
            </Text>
          ))}
        </View>
      ) : null}

      {ids.length === 0 ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          No JSONC agent overrides or custom agents in this scope.
        </Text>
      ) : (
        ids.map((id) => {
          const agent = agentsObj[id] ?? {};
          const isOpen = selectedId === id;
          const currentMode = typeof agent.mode === "string" ? agent.mode : "all";

          return (
            <View
              key={id}
              style={{
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface0,
                padding: 10,
                gap: 8,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setSelectedId(isOpen ? null : id)}
                  style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}
                >
                  <Icon
                    name={isOpen ? "ChevronDown" : "ChevronRight"}
                    size={15}
                    color={theme.colors.foregroundMuted}
                  />
                  <Text style={{ color: theme.colors.foreground, fontWeight: "700", fontSize: 13 }}>
                    {id}
                  </Text>
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                    ({currentMode})
                  </Text>
                </Pressable>
                {!disabled ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Remove agent ${id}`}
                    onPress={() => onDeletePath(["agents", id])}
                  >
                    <Icon name="Trash2" size={15} color={theme.colors.statusDanger} />
                  </Pressable>
                ) : null}
              </View>

              {isOpen ? (
                <View style={{ gap: 10, paddingTop: 6, borderTopWidth: 1, borderTopColor: theme.colors.border }}>
                  <SettingsSelect
                    label="Agent mode"
                    value={currentMode}
                    options={[
                      { value: "primary", label: "Primary" },
                      { value: "subagent", label: "Subagent" },
                      { value: "all", label: "Primary and subagent" },
                    ]}
                    disabled={disabled}
                    onValueChange={(mode) => onUpdatePath(["agents", id, "mode"], mode)}
                  />

                  <View style={{ gap: 4 }}>
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>Agent Model</Text>
                    <ModelFieldWidget
                      theme={theme}
                      value={agent.model}
                      modelIds={modelIds}
                      disabled={disabled}
                      onSave={(m) => onUpdatePath(["agents", id, "model"], m)}
                    />
                  </View>

                  <View style={{ gap: 4 }}>
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>Description</Text>
                    <CommitTextInput
                      theme={theme}
                      disabled={disabled}
                      value={typeof agent.description === "string" ? agent.description : ""}
                      placeholder="Short summary of when to use this agent"
                      onCommit={(txt) => onUpdatePath(["agents", id, "description"], txt.trim())}
                    />
                  </View>

                  <View style={{ gap: 4 }}>
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>Max Steps (integer)</Text>
                    <CommitTextInput
                      theme={theme}
                      monospace
                      keyboardType="numeric"
                      disabled={disabled}
                      value={typeof agent.steps === "number" ? String(agent.steps) : ""}
                      placeholder="e.g. 25"
                      onCommit={(txt) => {
                        const trimmed = txt.trim();
                        const parsed = Number(trimmed);
                        if (trimmed && Number.isSafeInteger(parsed) && parsed > 0) {
                          onUpdatePath(["agents", id, "steps"], parsed);
                        } else if (!trimmed) {
                          onDeletePath(["agents", id, "steps"]);
                        } else {
                          return "Enter a positive whole number up to 9007199254740991.";
                        }
                      }}
                    />
                  </View>

                  <SettingsSwitch
                    label="Hidden from picker"
                    disabled={disabled}
                    value={Boolean(agent.hidden)}
                    onValueChange={(v) => onUpdatePath(["agents", id, "hidden"], v)}
                  />
                  <SettingsSwitch
                    label="Disabled"
                    disabled={disabled}
                    value={Boolean(agent.disabled)}
                    onValueChange={(v) => onUpdatePath(["agents", id, "disabled"], v)}
                  />
                </View>
              ) : null}
            </View>
          );
        })
      )}

      {!disabled ? (
        <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
          <SafeCodeInput
            theme={theme}
            monospace
            value={newAgentId}
            onChangeText={setNewAgentId}
            placeholder="Agent name (e.g. reviewer or build)"
            style={{ flex: 1 }}
          />
          <Pressable
            accessibilityRole="button"
            disabled={!availableId}
            onPress={() => {
              if (!availableId) return;
              onUpdatePath(["agents", availableId], { mode: "subagent" }, { createOnly: true, onSuccess: () => {
                setNewAgentId((current) => current === newAgentId ? "" : current);
                setSelectedId(availableId);
              } });
            }}
            style={{
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderRadius: 6,
              backgroundColor: availableId ? theme.colors.accent : theme.colors.surface2,
            }}
          >
            <Text
              style={{
                color: availableId ? theme.colors.accentForeground : theme.colors.foregroundMuted,
                fontSize: 12,
                fontWeight: "600",
              }}
            >
              {!availableId && newAgentId.trim() ? "ID already exists" : "Add Agent"}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}
