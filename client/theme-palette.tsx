import type { PluginTheme } from "@getpaseo/plugin";
import { SettingsAction, SettingsCard } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import type { ResourceField } from "../shared/resources";
import { SafeCodeInput } from "./code-input";

const pageSize = 8;

export function ThemePalette({ theme, fields, values, editable, onChange }: {
  theme: PluginTheme; fields: ResourceField[]; values: Record<string, string>; editable: boolean;
  onChange(key: string, value: string): void;
}) {
  const [query, setQuery] = useState("");
  const [count, setCount] = useState(pageSize);
  const term = query.trim().toLowerCase();
  const filtered = term ? fields.filter((field) => field.label.toLowerCase().includes(term)) : fields;
  const muted = { color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 19 };
  return (
    <SettingsCard>
      <View style={{ padding: 14, gap: 8 }}>
        <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>Terminal palette</Text>
        <Text style={muted}>Direct colors only. References stay in the file. {editable ? "Use a hex color like #457ACC. A running terminal may reload your saved changes." : "Read-only preview."}</Text>
        {fields.length > pageSize ? (
          <SafeCodeInput theme={theme} accessibilityLabel="Find a color" placeholder="Find a color" value={query}
            onChangeText={(text) => { setQuery(text); setCount(pageSize); }} style={{ minHeight: 44 }} />
        ) : null}
        {!filtered.length ? <Text style={muted}>No matching colors.</Text> : null}
      </View>
      {filtered.slice(0, count).map((field) => {
        const value = values[field.key] ?? field.value;
        const valid = /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(value);
        return (
          <View key={field.key} style={{ gap: 6, paddingHorizontal: 14, paddingBottom: 14 }}>
            <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "500" }}>{field.label}</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
              <View accessibilityLabel={valid ? `Color ${value}` : "Invalid color"} accessible style={{ width: 44, height: 44,
                borderRadius: 8, borderWidth: 1, borderColor: theme.colors.foregroundMuted, backgroundColor: valid ? value : theme.colors.surface2 }} />
              <View style={{ flex: 1, minWidth: 0 }}>
                {editable ? <SafeCodeInput theme={theme} value={value} monospace accessibilityLabel={field.label} style={{ minHeight: 44 }}
                  onChangeText={(color) => onChange(field.key, color)} /> : <Text selectable style={{ color: theme.colors.foreground }}>{value}</Text>}
              </View>
            </View>
            {!valid ? <Text style={{ color: theme.colors.statusDanger }}>Enter a hex color.</Text> : field.hint ? <Text style={muted}>{field.hint}</Text> : null}
          </View>
        );
      })}
      {count < filtered.length ? <SettingsAction label={`${count} of ${filtered.length} colors`} actionLabel="Show more colors" onPress={() => setCount(count + pageSize)} /> : null}
    </SettingsCard>
  );
}
