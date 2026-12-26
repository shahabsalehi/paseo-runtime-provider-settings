import type { PluginTheme } from "@getpaseo/plugin";
import { SettingsAction, SettingsCard, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import type { ResourceField } from "../shared/resources";
import { SafeCodeInput } from "./code-input";
import { NavigationRow } from "./navigation-row";

// Keep long action lists in the existing scroll view: a terminal may have over 100 actions.
function SearchChoice({ field, theme, value, disabled, onSelect }: {
  field: ResourceField; theme: PluginTheme; value: string; disabled: boolean; onSelect(value: string): void;
}) {
  const [query, setQuery] = useState<string>();
  const [limit, setLimit] = useState(8);
  const title = field.label.toLowerCase();
  const label = (choice: string) => field.optionLabels?.[choice] ?? choice;
  const term = query?.trim().toLowerCase();
  const choices = query === undefined ? [] : field.options!.filter((option) => option && (!term || label(option).toLowerCase().includes(term)));
  return (
    <View>
      <SettingsAction label={`${field.label}: ${label(value) || "Not chosen"}`} disabled={disabled}
        actionLabel={query === undefined ? `Choose ${title}` : "Close list"}
        onPress={() => { setQuery(query === undefined ? "" : undefined); setLimit(8); }} />
      {query !== undefined && !disabled ? (
        <View>
          <View style={{ padding: 14, gap: 6 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{field.hint}</Text>
            <SafeCodeInput theme={theme} accessibilityLabel={`Find ${title}`} placeholder={`Find ${title}`} value={query}
              onChangeText={(text) => { setQuery(text); setLimit(8); }} style={{ minHeight: 44 }} />
            {!choices.length ? <Text style={{ color: theme.colors.foreground }}>No matching options.</Text> : null}
          </View>
          {choices.slice(0, limit).map((option) => (
            <NavigationRow key={option} theme={theme} label={label(option)} icon={value === option ? "Check" : undefined}
              onPress={() => { setQuery(undefined); onSelect(option); }} />
          ))}
          {limit < choices.length ? (
            <SettingsAction label={`${limit} of ${choices.length}`} actionLabel="Show more choices" onPress={() => setLimit(limit + 8)} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export function FileFields({ theme, fields, values, disabled, onChange }: {
  theme: PluginTheme; fields: ResourceField[]; values: Record<string, string>; disabled: boolean;
  onChange(key: string, value: string): void;
}) {
  return (
    <SettingsCard>
      {fields.map((field) => {
        if (field.when && !field.when.values.includes(values[field.when.key] ?? fields.find((f) => f.key === field.when!.key)?.value ?? "")) return null;
        const value = values[field.key] ?? field.value;
        if (field.options && field.optionLabels) {
          return <SearchChoice key={field.key} field={field} theme={theme} value={value} disabled={disabled} onSelect={(next) => onChange(field.key, next)} />;
        }
        return field.options ? (
          <SettingsSelect key={field.key} label={field.label} hint={field.hint} value={value}
            options={field.options.map((option) => ({ value: option, label: option || (field.required ? "Choose…" : "Default") }))}
            disabled={disabled} onValueChange={(next) => onChange(field.key, next)} />
        ) : (
          <View key={field.key} style={{ gap: 6, padding: 14 }}>
            <Text style={{ color: theme.colors.foreground, fontWeight: "600", fontSize: 14 }}>{field.label}</Text>
            {field.hint ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{field.hint}</Text> : null}
            <SafeCodeInput theme={theme} accessibilityLabel={field.label} editable={!disabled} value={value}
              multiline={field.multiline} monospace={field.multiline} onChangeText={(text) => onChange(field.key, text)}
              style={field.multiline ? { minHeight: 150, maxHeight: 400, textAlignVertical: "top" } : { minHeight: 44 }} />
          </View>
        );
      })}
    </SettingsCard>
  );
}
