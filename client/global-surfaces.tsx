import type { PluginScreenProps, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRpc, useWorkspace } from "@getpaseo/plugin/client";
import {
  Icon,
  ProviderIcon,
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsSection,
} from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Image, Pressable, Text, View } from "react-native";
import { listProvidersRpc, type ProviderSummary } from "../shared/contracts";
import { ProviderSettingsEditor } from "./editor";
import { workspaceSettingsGuide } from "./workspace-settings-guide";

function ProviderRuntimeRow({
  provider,
  theme,
  onOpenSettings,
  mode,
}: {
  provider: ProviderSummary;
  mode: "global" | "workspace";
  theme: PluginSurfaceProps["theme"];
  onOpenSettings: (provider: ProviderSummary) => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Configure ${mode} settings for ${provider.label}`}
      onPress={() => onOpenSettings(provider)}
      style={({ pressed }) => ({
        flexDirection: "row", alignItems: "center", gap: 12, padding: 14, minHeight: 52,
        backgroundColor: pressed ? theme.colors.surface2 : "transparent",
      })}
    >
      <ProviderIcon provider={provider.id} size={22} />
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text style={{ color: theme.colors.foreground, fontWeight: "600", fontSize: 15 }}>{provider.label}</Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          {provider.format.toUpperCase()}{provider.detectedVersion ? ` · ${provider.detectedVersion}` : ""}
        </Text>
      </View>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>Settings</Text>
      <Icon name="ChevronRight" size={16} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}

/**
 * Settings -> Runtime Providers hub.
 * Lists installed runtimes on the daemon host with a "Settings" button inside each supported runtime,
 * opening the dedicated Global configuration editor for that runtime.
 */
export function ProvidersSettingsHub({ theme, layout, host }: PluginSurfaceProps) {
  return <RuntimeProviderDirectory key={host.id} host={host} theme={theme} layout={layout} mode="global" inSettings />;
}

function WorkspaceScopeGuide({ theme }: { theme: PluginSurfaceProps["theme"] }) {
  return (
    <SettingsSection title="How workspace settings work">
      <SettingsCard>
        <View style={{ padding: 16, gap: 12 }}>
          <View style={{ gap: 4 }}>
            <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>Global defaults</Text>
            <Text style={{ color: theme.colors.foregroundMuted }}>
              Choose a runtime above to edit its defaults on this host. Workspaces inherit them unless you set an override.
            </Text>
          </View>
          <View style={{ height: 1, backgroundColor: theme.colors.border }} />
          <View style={{ gap: 4 }}>
            <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>Workspace overrides</Text>
            <Text style={{ color: theme.colors.foregroundMuted }}>
              Create or open a Paseo workspace, choose a runtime and model, then use its Settings button below the chat input.
              If prompted, select the workspace to edit.
            </Text>
          </View>
          <Image
            source={{ uri: workspaceSettingsGuide }}
            resizeMode="contain"
            accessible
            accessibilityRole="image"
            accessibilityLabel="Desktop chat composer with the workspace runtime Settings button highlighted beside the model controls below the input."
            style={{ width: "100%", maxWidth: 720, aspectRatio: 1200 / 340, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8 }}
          />
          <Text style={{ color: theme.colors.foregroundMuted }}>
            Workspace changes affect only that workspace’s native configuration. Reset an override to inherit the global value again.
            On phones, use Runtime settings in the workspace controls.
          </Text>
        </View>
      </SettingsCard>
    </SettingsSection>
  );
}

function RuntimeProviderDirectory({
  theme, layout, host, mode, workspacePath, workspaceName, initialProviderId, inSettings = false,
}: Pick<PluginSurfaceProps, "theme" | "layout" | "host"> & {
  mode: "global" | "workspace";
  initialProviderId?: string;
  workspacePath?: string | null;
  workspaceName?: string | null;
  inSettings?: boolean;
}) {
  const listProviders = useRpc(listProvidersRpc);
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(initialProviderId ?? null);

  const providersQuery = useQuery({
    queryKey: ["providerSettings.providers", host.id],
    queryFn: () => listProviders({}),
  });

  const providers = providersQuery.data?.providers ?? [];
  const selectedProvider = providers.find((provider) => provider.id === selectedProviderId);
  if (selectedProvider) {
    return (
      <ProviderSettingsEditor
        key={selectedProvider.id}
        hostId={host.id}
        providerId={selectedProvider.id}
        targets={selectedProvider.targets}
        mode={mode}
        workspacePath={workspacePath}
        workspaceName={workspaceName}
        inSettings={inSettings}
        onBack={() => setSelectedProviderId(null)}
        theme={theme}
        compact={layout.compact}
      />
    );
  }

  const picker = (
    <SettingsSection title={mode === "workspace" ? "Choose a runtime for this workspace" : "Installed runtimes"}>
      {providersQuery.isLoading ? (
        <Text style={{ color: theme.colors.foregroundMuted }}>Detecting installed runtimes…</Text>
      ) : providers.length ? (
        <SettingsCard>
          {providers.map((provider) => (
            <ProviderRuntimeRow
              key={provider.id}
              provider={provider}
              theme={theme}
              mode={mode}
              onOpenSettings={(p) => setSelectedProviderId(p.id)}
            />
          ))}
        </SettingsCard>
      ) : (
        <SettingsCard>
          <SettingsAction
            label={providersQuery.isError ? "Could not check this host’s runtimes." : "No supported runtime was detected on this host."}
            actionLabel="Check again"
            disabled={providersQuery.isFetching}
            onPress={() => void providersQuery.refetch()}
          />
        </SettingsCard>
      )}
    </SettingsSection>
  );
  const padding = layout.compact ? 14 : 22;
  const guide = mode === "global" ? <WorkspaceScopeGuide theme={theme} /> : null;
  return inSettings ? <View style={{ padding, gap: 18 }}>{picker}{guide}</View> : (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding, gap: 18 }}>{picker}{guide}</ScrollView>
  );
}

/** Full-screen settings for workspace-header, setup, and command-center entries. */
export function GlobalProviderSettingsScreen({
  params,
  host,
  theme,
  layout,
}: PluginScreenProps) {
  const mode = params.mode === "workspace" ? "workspace" : "global";
  const workspace = useWorkspace(params.workspaceId ?? "");
  const workspacePath = params.workspacePath ?? workspace?.directory;
  const workspaceName = params.workspaceName ?? workspace?.title ?? workspace?.name;

  return (
    <RuntimeProviderDirectory
      key={`${host.id}:${params.providerId ?? ""}:${mode}:${workspacePath ?? params.workspaceId ?? ""}`}
      host={host}
      theme={theme}
      layout={layout}
      initialProviderId={params.providerId}
      mode={mode}
      workspacePath={workspacePath}
      workspaceName={workspaceName}
    />
  );
}
