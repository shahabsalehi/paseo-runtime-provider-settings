import type { PluginTheme } from "@getpaseo/plugin";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { Platform, type StyleProp, type TextInputProps, type TextStyle } from "react-native";

export interface SafeCodeInputProps extends Omit<TextInputProps, "style"> {
  theme: PluginTheme;
  monospace?: boolean;
  style?: StyleProp<TextStyle>;
}

const MONO_FONT = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: "monospace",
});

/**
 * Cross-platform React Native TextInput hardened for config keys, JSONC, and code values.
 * Disables iOS smart quotes/dashes and mobile autocorrect so config syntax is never corrupted.
 */
export function SafeCodeInput({
  theme,
  monospace = false,
  style,
  placeholderTextColor,
  ...rest
}: SafeCodeInputProps) {
  return (
    <TextInput
      autoCapitalize="none"
      autoCorrect={false}
      spellCheck={false}
      placeholderTextColor={placeholderTextColor ?? theme.colors.foregroundMuted}
      style={[
        {
          color: theme.colors.foreground,
          backgroundColor: theme.colors.surface0,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 6,
          paddingHorizontal: 10,
          paddingVertical: 8,
          fontSize: monospace ? (theme.fontSize?.code ?? 13) : (theme.fontSize?.sm ?? 13),
          fontFamily: monospace ? MONO_FONT : undefined,
        },
        style,
      ]}
      {...rest}
    />
  );
}
