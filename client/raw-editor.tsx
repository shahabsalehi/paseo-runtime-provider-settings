import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import type { ParseIssue, RawTextState, ScopeKind, ValidationIssue } from "../shared/contracts";
import { SafeCodeInput } from "./code-input";

type RawDraft = Pick<RawTextState, "content" | "revision">;

export interface RawEditorViewProps {
  theme: PluginTheme;
  formatLabel: string;
  scope: ScopeKind;
  rawState: RawTextState | undefined;
  isLoading: boolean;
  isSaving: boolean;
  saveError: string | null;
  draft: RawDraft | null;
  onDraftChange: (draft: RawDraft | null) => void;
  onSave: (draft: RawDraft) => void;
  onReload: () => void;
}

export function RawEditorView({
  theme,
  formatLabel,
  scope,
  rawState,
  isLoading,
  isSaving,
  saveError,
  draft,
  onDraftChange,
  onSave,
  onReload,
}: RawEditorViewProps) {

  if (isLoading && !rawState) {
    return (
      <View style={{ padding: 20 }}>
        <Text style={{ color: theme.colors.foregroundMuted }}>Loading raw configuration...</Text>
      </View>
    );
  }

  if (!rawState) {
    return (
      <View style={{ padding: 20 }}>
        <Text style={{ color: theme.colors.statusDanger }}>Unable to load raw file state.</Text>
      </View>
    );
  }

  const stale = draft !== null && draft.revision !== rawState.revision;
  const disabled = !draft || stale || isSaving;
  const parseErrors: ParseIssue[] = rawState.parseErrors ?? [];
  const validationErrors: ValidationIssue[] = rawState.validationErrors ?? [];

  return (
    <View style={{ gap: 12 }}>
      <View
        style={{
          padding: 12,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
          gap: 6,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
            <Icon name="FileCode" size={15} color={theme.colors.accent} />
            <Text style={{ color: theme.colors.foreground, fontWeight: "600", fontSize: 13 }}>
              {scope === "workspace_local" ? "Private Workspace File"
                : scope === "workspace" ? "Workspace File"
                : scope === "profile" ? "Codex profile"
                : scope === "managed" ? "Managed Policy File" : "Global File"}
            </Text>
          </View>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
            {!rawState.writable ? "Read only" : rawState.exists ? "Existing file" : "Will be created on save"}
          </Text>
        </View>
        <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          {rawState.filePath}
        </Text>
      </View>

      {parseErrors.length > 0 ? (
        <View
          style={{
            padding: 12,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.statusDanger,
            backgroundColor: theme.colors.statusDanger + "16",
            gap: 4,
          }}
        >
          <Text style={{ color: theme.colors.statusDanger, fontWeight: "700", fontSize: 13 }}>
            {formatLabel} Syntax Error Detected
          </Text>
          {parseErrors.map((err, idx) => (
            <Text key={idx} style={{ color: theme.colors.foreground, fontSize: 12 }}>
              Line {err.line}, Column {err.column}: {err.message}
            </Text>
          ))}
        </View>
      ) : null}

      {validationErrors.length > 0 ? (
        <View
          style={{
            padding: 12,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.statusWarning,
            backgroundColor: theme.colors.statusWarning + "16",
            gap: 4,
          }}
        >
          <Text style={{ color: theme.colors.statusWarning, fontWeight: "700", fontSize: 13 }}>
            Schema Validation Warnings in Current File
          </Text>
          {validationErrors.map((err, idx) => (
            <Text key={idx} style={{ color: theme.colors.foreground, fontSize: 12 }}>
              {err.path}: {err.message}
            </Text>
          ))}
        </View>
      ) : null}

      {saveError || stale ? (
        <View
          style={{
            padding: 12,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.statusDanger,
            backgroundColor: theme.colors.statusDanger + "16",
          }}
        >
          <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
            {saveError ?? "Configuration changed on disk. Copy your draft before reloading the file."}
          </Text>
        </View>
      ) : null}

      <SafeCodeInput
        theme={theme}
        monospace
        multiline
        editable={rawState.writable && !isSaving}
        accessibilityLabel={`Raw ${formatLabel} configuration`}
        value={draft?.content ?? rawState.content}
        onChangeText={(content) => onDraftChange(content === rawState.content
          ? null : { content, revision: draft?.revision ?? rawState.revision })}
        style={{
          minHeight: 320,
          textAlignVertical: "top",
          padding: 12,
        }}
      />

      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: 10 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Discard raw changes"
          disabled={isSaving}
          onPress={onReload}
          style={{
            paddingHorizontal: 14,
            paddingVertical: 9,
            borderRadius: 6,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
          }}
        >
          <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>
            Reload from Disk
          </Text>
        </Pressable>

        {rawState.writable ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Validate and save raw ${formatLabel}`}
            disabled={disabled}
            onPress={() => { if (draft && !disabled) onSave(draft); }}
            style={{
              paddingHorizontal: 16,
              paddingVertical: 9,
              borderRadius: 6,
              backgroundColor: disabled ? theme.colors.surface2 : theme.colors.accent,
            }}
          >
            <Text
              style={{
                color: disabled ? theme.colors.foregroundMuted : theme.colors.accentForeground,
                fontSize: 13,
                fontWeight: "600",
              }}
            >
              {isSaving ? "Validating & Saving..." : `Validate & Save ${formatLabel}`}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}
