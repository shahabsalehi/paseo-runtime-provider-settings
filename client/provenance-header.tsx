import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import type { ProvenanceEntry, ScopeKind } from "../shared/contracts";

export function formatShortValue(val: unknown): string {
  if (val === undefined) return "unset";
  if (typeof val === "string") return val.length > 38 ? `"${val.slice(0, 35)}..."` : `"${val}"`;
  if (typeof val === "boolean" || typeof val === "number") return String(val);
  if (Array.isArray(val)) return `[${val.length} item${val.length === 1 ? "" : "s"}]`;
  if (val && typeof val === "object") {
    const keys = Object.keys(val as Record<string, unknown>);
    return `{${keys.length} key${keys.length === 1 ? "" : "s"}}`;
  }
  return String(val);
}

export interface FieldHeaderProps {
  theme: PluginTheme;
  title: string;
  description?: string;
  metadataOnly?: boolean;
  deprecated?: boolean;
  editingScope: ScopeKind;
  isEffectivePreview: boolean;
  orderedDirectives?: boolean;
  hasLocalValue: boolean;
  provenance?: ProvenanceEntry;
  disabled?: boolean;
  onReset?: () => void;
}

export function FieldHeader({
  theme,
  title,
  description,
  metadataOnly,
  deprecated,
  editingScope,
  isEffectivePreview,
  orderedDirectives,
  hasLocalValue,
  provenance,
  disabled,
  onReset,
}: FieldHeaderProps) {
  const lockedByManaged = Boolean(provenance?.lockedByManaged);

  let badgeLabel = "Default";
  let badgeBg = theme.colors.surface2;
  let badgeFg = theme.colors.foregroundMuted;

  if (lockedByManaged) {
    badgeLabel = "Managed Policy";
    badgeBg = theme.colors.statusWarning + "22";
    badgeFg = theme.colors.statusWarning;
  } else if (isEffectivePreview) {
    if (orderedDirectives && provenance) {
      badgeLabel = "Configured order";
    } else if (provenance?.mergesWorkspaceList && Array.isArray(provenance.inheritedValue)) {
      badgeLabel = "Merged list";
    } else if (provenance?.sourceScope === "workspace" || provenance?.sourceScope === "workspace_local") {
      badgeLabel = "Workspace";
      badgeBg = theme.colors.accent + "22";
      badgeFg = theme.colors.accent;
    } else if (provenance?.sourceScope === "profile") {
      badgeLabel = "Profile";
    } else if (provenance?.sourceScope === "project") {
      badgeLabel = "Project";
    } else if (provenance?.sourceScope === "global") {
      badgeLabel = "Global";
      badgeBg = theme.colors.statusSuccess + "22";
      badgeFg = theme.colors.statusSuccess;
    }
  } else if (editingScope === "profile") {
    badgeLabel = hasLocalValue ? "Profile override" : provenance?.sourceScope === "global" ? "Inherited from Global" : "Default";
  } else if (editingScope === "workspace" || editingScope === "workspace_local") {
    if (hasLocalValue) {
      badgeLabel = orderedDirectives ? "Workspace directives"
        : provenance?.mergesWorkspaceList ? "Workspace entries" : "Workspace Override";
      badgeBg = theme.colors.accent + "24";
      badgeFg = theme.colors.accent;
    } else if (provenance && provenance.sourceScope !== "system") {
      badgeLabel = provenance.sourceScope === "global" ? "Inherited from Global"
        : provenance.sourceScope === "profile" ? "Inherited from profile"
        : provenance.sourceScope === "project" ? "Inherited from project" : "Inherited from workspace settings";
      badgeBg = theme.colors.statusSuccess + "20";
      badgeFg = theme.colors.statusSuccess;
    }
  } else if (editingScope === "global") {
    if (hasLocalValue) {
      badgeLabel = "Global";
      badgeBg = theme.colors.statusSuccess + "20";
      badgeFg = theme.colors.statusSuccess;
    }
  }
  if (!hasLocalValue && provenance?.sourceScope === "system") badgeLabel = "System defaults";

  const resetLabel = orderedDirectives
    ? "Clear this scope"
    : editingScope === "profile" ? "Reset to base"
    : editingScope === "workspace" || editingScope === "workspace_local"
      ? provenance?.inheritedFrom && provenance.inheritedFrom !== "global" ? "Reset to inherited" : "Reset to Global"
      : "Reset to default";

  return (
    <View style={{ gap: 4 }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        {!metadataOnly || deprecated ? <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, flexShrink: 1 }}>
          <Text
            style={{
              color: theme.colors.foreground,
              fontSize: theme.fontSize?.base ?? 14,
              fontWeight: "600",
            }}
          >
            {metadataOnly ? null : title}
          </Text>
          {deprecated ? (
            <View
              style={{
                paddingHorizontal: 6,
                paddingVertical: 2,
                borderRadius: 4,
                backgroundColor: theme.colors.statusWarning + "22",
              }}
            >
              <Text style={{ color: theme.colors.statusWarning, fontSize: 11, fontWeight: "600" }}>
                Legacy V1
              </Text>
            </View>
          ) : null}
        </View> : null}

        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 8,
              paddingVertical: 3,
              borderRadius: 999,
              backgroundColor: badgeBg,
            }}
          >
            {lockedByManaged ? <Icon name="Lock" size={11} color={badgeFg} /> : null}
            <Text style={{ color: badgeFg, fontSize: 11, fontWeight: "600" }}>{badgeLabel}</Text>
          </View>

          {!isEffectivePreview && hasLocalValue && !lockedByManaged && !disabled && onReset ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${resetLabel} for ${title}`}
              onPress={onReset}
              style={{
                paddingHorizontal: 8,
                paddingVertical: 3,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface0,
              }}
            >
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "500" }}>
                {resetLabel}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      {description && !metadataOnly ? (
        <Text
          style={{
            color: theme.colors.foregroundMuted,
            fontSize: theme.fontSize?.sm ?? 12,
            lineHeight: 17,
          }}
        >
          {description}
        </Text>
      ) : null}

      {provenance?.sourceLabel ? (
        <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          {orderedDirectives ? "File order" : "Effective source"}: {provenance.sourceLabel}
        </Text>
      ) : null}
      {!orderedDirectives &&
      editingScope === "workspace" &&
      hasLocalValue &&
      provenance?.inheritedFrom === "global" &&
      provenance.inheritedValue !== undefined ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
          {provenance.mergesWorkspaceList ? "Global entries included" : "Global value"}: {formatShortValue(provenance.inheritedValue)}
        </Text>
      ) : null}

      {lockedByManaged ? (
        <Text style={{ color: theme.colors.statusWarning, fontSize: 11 }}>
          Locked by system Managed Policy; local changes cannot override this setting.
        </Text>
      ) : null}
    </View>
  );
}
