import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl, useRpc } from "@getpaseo/plugin/client";
import { Icon, Loading, ProviderIcon, ScrollView, SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import {
  deleteSettingRpc,
  getConfigStateRpc,
  getPaseoLaunchPolicyRpc,
  getRawTextRpc,
  listProvidersRpc,
  refreshSchemasRpc,
  saveRawTextRpc,
  updateSettingRpc,
  type ConfigState,
  type JsonPathSegment,
  type ScopeKind,
  type TargetDescriptor,
  type UiSchemaNode,
  type WorkspaceSummary,
} from "../shared/contracts";
import { SafeCodeInput } from "./code-input";
import { RawEditorView } from "./raw-editor";
import { SchemaNodeEditor } from "./schema-renderer";

export interface ProviderSettingsEditorProps {
  hostId: string;
  providerId: string;
  launchProviderId?: string;
  targets?: readonly TargetDescriptor[];
  mode: "global" | "workspace";
  workspacePath?: string | null;
  workspaceName?: string | null;
  inSettings?: boolean;
  onBack?: () => void;
  theme: PluginTheme;
  compact: boolean;
}

type EditorView = "form" | "options" | "effective" | "raw" | "paseo";

const PASEO_TOOL_HINTS = {
  automatic: "Paseo adds enabled tools automatically at launch. Nothing to copy.",
  limited: "Paseo adds tools at launch, except those excluded by this provider’s Paseo policy.",
  "host-off": "Paseo tools are turned off on this host. A native setting won’t turn them on.",
  "provider-off": "Paseo tools are turned off for this provider. A native setting won’t turn them on.",
};

const CATEGORY_ICONS: Record<string, string> = {
  "Models & Execution": "Cpu",
  "Permissions & Security": "Shield",
  "MCP Servers": "Plug",
  "Providers": "Server",
  "Agents": "Bot",
  "Commands, Skills & Context": "BookOpen",
  "Plugins, Hooks & Context": "Puzzle",
  "Workspace & Tools": "FolderGit2",
  "Appearance & UI": "Palette",
  "Plugins": "Puzzle",
  "System & Experimental": "Settings2",
};

function NavigationRow({
  theme, label, hint, icon, onPress,
}: {
  theme: PluginTheme;
  label: string;
  hint?: string;
  icon?: string;
  onPress(): void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48, paddingVertical: 10,
        paddingHorizontal: 14, backgroundColor: pressed ? theme.colors.surface2 : "transparent",
      })}
    >
      {icon ? <Icon name={icon} size={17} color={theme.colors.foregroundMuted} /> : null}
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "500" }}>{label}</Text>
        {hint ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{hint}</Text> : null}
      </View>
      <Icon name="ChevronRight" size={16} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}

function filterNode(node: UiSchemaNode, query: string): UiSchemaNode | null {
  if (!query || `${node.key} ${node.title} ${node.description} ${node.section}`.toLowerCase().includes(query)) return node;
  const properties = node.properties?.flatMap((child) => {
    const match = filterNode(child, query);
    return match ? [match] : [];
  });
  if (!properties?.length) return null;
  return node.widget || properties.length === node.properties?.length ? node : { ...node, properties };
}

export function ProviderSettingsEditor({
  hostId,
  providerId,
  launchProviderId,
  targets,
  mode: initialMode,
  workspacePath: initialPath,
  workspaceName: initialName,
  inSettings = false,
  onBack,
  theme,
  compact,
}: ProviderSettingsEditorProps) {
  const toast = useToast();
  const queryClient = useQueryClient();

  const [mode, setMode] = useState(initialMode);
  const [workspace, setWorkspace] = useState<WorkspaceSummary | null>(null);
  const [targetId, setTargetId] = useState<string | null>(null);
  const [selectedPaseoProviderId, setSelectedPaseoProviderId] = useState<string>();
  const [workspaceScope, setWorkspaceScope] = useState<ScopeKind | null>(null);
  const [view, setView] = useState<EditorView>("form");
  const [managedPath, setManagedPath] = useState<string>();
  const [rawDraft, setRawDraft] = useState<{ content: string; revision: string } | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedSection, setSelectedSection] = useState<string | null>(null);
  const [showLegacy, setShowLegacy] = useState(false);
  const [lastMutationError, setLastMutationError] = useState<string | null>(null);

  const workspacePath = mode === "workspace" ? workspace?.directory ?? initialPath ?? null : null;
  const workspaceName = workspace?.name ?? initialName ?? workspacePath?.split(/[\\/]/).pop() ?? "Workspace";
  const listProviders = useRpc(listProvidersRpc);
  const hostData = useQuery({
    queryKey: ["providerSettings.providers", hostId],
    enabled: !targets,
    queryFn: () => listProviders({}),
  });
  const provider = hostData.data?.providers.find((entry) => entry.id === providerId);
  const paseoProviderIds = provider?.paseoProviderIds ?? [];
  const paseoProviderId = launchProviderId ?? (selectedPaseoProviderId && paseoProviderIds.includes(selectedPaseoProviderId)
    ? selectedPaseoProviderId : paseoProviderIds[0]);
  const availableWorkspaces = hostData.data?.workspaces ?? [];
  const availableTargets = (targets ?? provider?.targets)?.filter((target) => target.scopes.some((scope) => mode === "global"
    ? scope.id === "global"
    : scope.id === "workspace" || scope.id === "workspace_local")) ?? [];
  const selectedTarget = availableTargets.find((target) => target.id === targetId) ?? availableTargets[0];
  const effectiveTargetId = selectedTarget?.id ?? "runtime";

  const getConfigState = useRpc(getConfigStateRpc);
  const getPaseoLaunchPolicy = useRpc(getPaseoLaunchPolicyRpc);
  const updateSetting = useRpc(updateSettingRpc);
  const deleteSetting = useRpc(deleteSettingRpc);
  const getRawText = useRpc(getRawTextRpc);
  const saveRawText = useRpc(saveRawTextRpc);
  const refreshSchemas = useRpc(refreshSchemasRpc);

  const location = { providerId, targetId: effectiveTargetId, workspacePath: workspacePath ?? undefined };

  const canQuery = mode === "global" || Boolean(workspacePath);

  const configQuery = useQuery({
    queryKey: ["providerSettings.state", hostId, location],
    enabled: canQuery,
    queryFn: () => getConfigState(location),
  });

  const paseoPolicy = useQuery({
    queryKey: ["providerSettings.paseoPolicy", hostId, paseoProviderId],
    enabled: view === "paseo" && Boolean(paseoProviderId),
    queryFn: () => getPaseoLaunchPolicy({ paseoProviderId: paseoProviderId! }),
  });

  const target = configQuery.data?.target ?? selectedTarget;
  const formatLabel = (target?.format ?? "jsonc").toUpperCase();
  const workspaceScopes = target?.scopes.filter((scope) => scope.writable &&
    (scope.id === "workspace" || scope.id === "workspace_local")) ?? [];
  const editingScope: ScopeKind = mode === "global" ? "global"
    : workspaceScopes.find((scope) => scope.id === workspaceScope)?.id ?? workspaceScopes[0]?.id ?? "workspace";
  const locator = { ...location, scope: editingScope };
  const rawScope = managedPath ? "managed" : editingScope;
  const rawLocator = { ...location, scope: rawScope, filePath: managedPath };
  const activeScopeState = configQuery.data?.scopes.find((scope) => scope.scope === editingScope);
  const scopeReadOnly = activeScopeState?.writable === false;

  const rawQuery = useQuery({
    queryKey: ["providerSettings.raw", hostId, rawLocator],
    enabled: Boolean(configQuery.data) && view === "raw" && (!scopeReadOnly || Boolean(managedPath)),
    gcTime: 0,
    queryFn: () => getRawText(rawLocator),
  });

  async function onSaveSuccess(next: ConfigState, { providerId, targetId, workspacePath, scope }: typeof locator) {
    // Navigation can change the active editor while the submitted RPC is in flight.
    const submitted = { providerId, targetId, workspacePath };
    queryClient.setQueryData(["providerSettings.state", hostId, submitted], next);
    setLastMutationError(null);
    toast.show(next.target.reloadHint, { variant: "success" });
    await queryClient.invalidateQueries({ queryKey: ["providerSettings.raw", hostId, { ...submitted, scope }] });
  }

  function onSaveFailure(err: unknown, submitted: typeof location & { scope?: ScopeKind }) {
    const msg = err instanceof Error ? err.message : "Failed to update configuration";
    if (submitted.providerId === providerId && submitted.targetId === effectiveTargetId &&
        submitted.workspacePath === location.workspacePath && (!submitted.scope || submitted.scope === editingScope)) {
      setLastMutationError(msg);
    }
    toast.error(msg);
  }

  const updateMutation = useMutation({
    mutationFn: (input: typeof locator & { jsonPath: JsonPathSegment[]; value: unknown; createOnly?: boolean }) =>
      updateSetting(input),
    onSuccess: onSaveSuccess,
    onError: onSaveFailure,
  });

  const deleteMutation = useMutation({
    mutationFn: (input: typeof locator & { jsonPath: JsonPathSegment[] }) => deleteSetting(input),
    onSuccess: onSaveSuccess,
    onError: onSaveFailure,
  });

  const saveRawMutation = useMutation({
    mutationFn: (input: typeof locator & { content: string; revision: string }) => saveRawText(input),
    onSuccess: onSaveSuccess,
    onError: onSaveFailure,
  });

  const refreshSchemaMutation = useMutation({
    mutationFn: (input: typeof location) => refreshSchemas(input),
    onSuccess: (next, submitted) => {
      queryClient.setQueryData(["providerSettings.state", hostId, submitted], next);
      const message = !next.target.schemaUrl
        ? "Refreshed runtime settings schema"
        : next.schemaSource === "remote_cache"
          ? "Refreshed JSON Schema"
          : "Using bundled schema (remote refresh unavailable)";
      toast.show(message, { variant: next.target.schemaUrl && next.schemaSource !== "remote_cache" ? "info" : "success" });
    },
    onError: onSaveFailure,
  });

  const isMutating =
    updateMutation.isPending || deleteMutation.isPending || saveRawMutation.isPending || refreshSchemaMutation.isPending;

  const localValues = activeScopeState?.values ?? {};
  const query = searchQuery.trim().toLowerCase();
  const sections = useMemo(() => {
    const groups = new Map<string, UiSchemaNode[]>();
    for (const node of configQuery.data?.schemaNodes ?? []) {
      if (!query && node.deprecated && !showLegacy && localValues[node.key] === undefined) continue;
      const match = filterNode(node, query);
      if (!match) continue;
      const fields = groups.get(node.section);
      if (fields) fields.push(match);
      else groups.set(node.section, [match]);
    }
    return groups;
  }, [configQuery.data?.schemaNodes, localValues, query, showLegacy]);

  function selectWorkspace(next: WorkspaceSummary, destination: EditorView) {
    setWorkspace(next);
    setLastMutationError(null);
    setSearchQuery("");
    setSelectedSection(null);
    setView(destination);
  }

  function changeMode(next: "global" | "workspace") {
    setMode(next);
    setView("form");
    setTargetId(null);
    setSelectedSection(null);
    setSearchQuery("");
    setLastMutationError(null);
  }

  const choosingWorkspace = mode === "workspace" && !workspacePath;
  const providerLabel = configQuery.data?.providerLabel ?? provider?.label ?? providerId;
  const overviewTitle = mode === "workspace" && workspacePath ? workspaceName
    : effectiveTargetId === "cli" ? "OpenCode Terminal TUI" : providerLabel;
  const readOnly = view === "effective" || scopeReadOnly;
  const formState = !readOnly && editingScope === "workspace" && configQuery.data?.sharedView
    ? configQuery.data.sharedView : configQuery.data;
  const scopeDetail = mode === "workspace" && workspaceScopes.length > 1
    ? workspaceScopes.find((scope) => scope.id === editingScope)?.label : undefined;
  const title = view === "options" ? "Options" : view === "effective" ? "Effective settings"
    : view === "paseo" ? "Tools, skills & MCP"
    : view === "raw" ? `Raw ${formatLabel}` : !query && selectedSection ? selectedSection : overviewTitle;
  const backAction = view !== "form"
    ? () => {
        if (view === "raw" && rawDraft) {
          setLastMutationError("Save your draft or use Reload from Disk to discard it before leaving.");
          return;
        }
        setManagedPath(undefined);
        setView(view === "options" || view === "paseo" ? "form" : "options");
      }
    : selectedSection || query ? () => { setSelectedSection(null); setSearchQuery(""); }
      : mode === "global" && initialMode === "workspace" ? () => changeMode("workspace") : onBack;
  const backLabel = view === "effective" || view === "raw" ? "Back to Options"
    : view === "options" || view === "paseo" ? "Back to settings" : selectedSection || query ? "Back to categories"
      : mode === "global" && initialMode === "workspace" ? "Back to workspace settings" : "Back to Runtime Providers";
  const showIndex = view === "form" && !query && !selectedSection && sections.size > 1;
  const currentWorkspace = workspace ?? availableWorkspaces.find((ws) => ws.directory === workspacePath);
  const notices = configQuery.data?.runtimeNotices ?? [];
  const buttonStyle = { width: 44, height: 44, alignItems: "center", justifyContent: "center" } as const;

  function body(content: ReactNode) {
    const style = { padding: compact ? 12 : 18, gap: 14 };
    return inSettings ? <View style={style}>{content}</View> : (
      <ScrollView
        key={`${view}:${effectiveTargetId}:${editingScope}:${selectedSection ?? ""}`}
        style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={style}
      >
        {content}
      </ScrollView>
    );
  }

  return (
    <View style={{ flex: inSettings ? undefined : 1, minHeight: 0, backgroundColor: theme.colors.surface0 }}>
      <View testID="settings-scope" style={{
        flexDirection: "row", alignItems: "center", gap: 8, minHeight: 60,
        paddingVertical: 4, paddingHorizontal: compact ? 12 : 18,
        borderBottomWidth: 1, borderBottomColor: theme.colors.border,
      }}>
        {backAction ? (
          <Pressable accessibilityRole="button" accessibilityLabel={backLabel} onPress={backAction} style={buttonStyle}>
            <Icon name="ArrowLeft" size={18} color={theme.colors.foreground} />
          </Pressable>
        ) : <ProviderIcon provider={providerId} size={20} />}
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={{
            color: mode === "workspace" && view !== "paseo" ? theme.colors.statusWarning : theme.colors.accent,
            fontSize: 11, fontWeight: "700",
          }}>
            {view === "paseo" ? "PASEO HOST" : managedPath ? "MANAGED POLICY · READ ONLY" : mode === "workspace" ? "WORKSPACE SCOPE" : "GLOBAL SCOPE"}
            {view !== "paseo" && !managedPath && scopeDetail ? ` · ${scopeDetail}` : ""}
          </Text>
          <Text numberOfLines={1} accessibilityRole="header" style={{ color: theme.colors.foreground, fontSize: 16, fontWeight: "700" }}>
            {title}
          </Text>
        </View>
        {view === "form" && !choosingWorkspace ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Settings options" onPress={() => setView("options")} style={buttonStyle}>
            <Icon name="Ellipsis" size={21} color={theme.colors.foreground} />
          </Pressable>
        ) : null}
      </View>

      {choosingWorkspace ? body(
        <SettingsSection title="Select a Workspace to Configure Overrides">
          {availableWorkspaces.length ? (
            <SettingsCard>
              {availableWorkspaces.map((ws) => (
                <NavigationRow key={ws.id} theme={theme} label={ws.name} hint={ws.directory}
                  onPress={() => selectWorkspace(ws, "form")} />
              ))}
            </SettingsCard>
          ) : (
            <Text style={{ color: theme.colors.foregroundMuted }}>
              {hostData.isPending ? "Loading workspaces…" : hostData.isError ? "Unable to load workspaces." : "No workspaces on this host yet."}
            </Text>
          )}
          <SettingsCard>
            <NavigationRow theme={theme} label="Open Global Defaults" icon="Globe" onPress={() => changeMode("global")} />
          </SettingsCard>
        </SettingsSection>,
      ) : view === "paseo" ? body(
        <>
          <SettingsSection title="Managed by Paseo">
            <SettingsCard>
              {!launchProviderId && paseoProviderId && paseoProviderIds.length > 1 ? (
                <SettingsSelect label="Paseo provider" hint="Launch policies are set separately for each provider ID."
                  value={paseoProviderId} options={paseoProviderIds.map((id) => ({ value: id, label: id }))}
                  onValueChange={setSelectedPaseoProviderId} />
              ) : paseoProviderId ? <SettingsRow label="Paseo provider" hint={paseoProviderId} /> : null}
              <SettingsRow label="Built-in tools" hint={paseoPolicy.data ? PASEO_TOOL_HINTS[paseoPolicy.data.tools]
                : paseoPolicy.isError ? "Couldn’t read this host’s tool policy. Check Enable tools in Paseo."
                : !paseoProviderId && !hostData.isPending ? "No matching Paseo provider could be detected."
                : "Checking this host’s tool policy…"} />
              <SettingsRow label="Paseo skills"
                hint="Install once in Tools & prompts. Compatible runtimes discover the installed skills on this host." />
              <SettingsRow label="Session MCP"
                hint="Paseo launches supported agents with MCP servers supplied by the session or a plugin. There’s no host server list to import. Paseo’s MCP Server setting is for outside clients." />
              <SettingsRow label="Launch options"
                hint={paseoPolicy.data?.hasProviderOptions
                  ? "This provider has Paseo launch defaults. Those and session selections are separate from the native files."
                  : "Paseo’s model, mode, and other session selections are separate from the native files."} />
            </SettingsCard>
          </SettingsSection>
          <SettingsSection title="Manage on the host">
            <SettingsCard>
              <NavigationRow theme={theme} label="Open Paseo Settings" hint="Select this host, then open Tools & prompts."
                icon="Settings" onPress={() => void openExternalUrl("paseo://settings")} />
            </SettingsCard>
          </SettingsSection>
        </>,
      ) : view === "options" ? body(
        <>
          <SettingsSection title="Editing target">
            <SettingsCard>
              {mode === "workspace" && availableWorkspaces.length > 1 ? (
                <SettingsSelect
                  label="Workspace"
                  value={currentWorkspace?.id ?? ""}
                  options={[
                    ...(!currentWorkspace ? [{ label: workspaceName, value: "" }] : []),
                    ...availableWorkspaces.map((ws) => ({ label: ws.name, value: ws.id })),
                  ]}
                  disabled={isMutating}
                  onValueChange={(id) => {
                    const next = availableWorkspaces.find((ws) => ws.id === id);
                    if (next) selectWorkspace(next, "options");
                  }}
                />
              ) : null}
              {availableTargets.length > 1 ? (
                <SettingsSelect label="Configuration" value={effectiveTargetId}
                  options={availableTargets.map((file) => ({ value: file.id, label: file.shortLabel }))}
                  disabled={isMutating}
                  onValueChange={(id) => {
                    setTargetId(id);
                    setSelectedSection(null);
                    setSearchQuery("");
                    setLastMutationError(null);
                  }} />
              ) : null}
              {mode === "workspace" && workspaceScopes.length > 1 ? (
                <SettingsSelect<ScopeKind> label="Write to" value={editingScope}
                  options={workspaceScopes.map((scope) => ({ value: scope.id, label: scope.label }))}
                  disabled={isMutating}
                  onValueChange={(scope) => { setWorkspaceScope(scope); setLastMutationError(null); }}
                />
              ) : null}
              {initialMode === "workspace" ? (
                <NavigationRow theme={theme}
                  label={mode === "workspace" ? "Open Global Defaults" : "Back to workspace settings"}
                  icon={mode === "workspace" ? "Globe" : "FolderGit2"}
                  onPress={() => changeMode(mode === "workspace" ? "global" : "workspace")}
                />
              ) : null}
              {activeScopeState?.filePath ? (
                <Text selectable style={{ padding: 14, color: theme.colors.foregroundMuted, fontSize: 12 }}>
                  {activeScopeState.filePath}
                </Text>
              ) : null}
            </SettingsCard>
          </SettingsSection>
          <SettingsSection title="Advanced">
            <SettingsCard>
              <NavigationRow theme={theme} label="Effective settings" hint="Read-only view of the combined native files."
                icon="Layers" onPress={() => { setSearchQuery(""); setView("effective"); }} />
              {!scopeReadOnly && configQuery.data ? (
                <NavigationRow theme={theme} label={`Raw ${formatLabel}`} hint="Edit this configuration file directly."
                  icon="FileCode" onPress={() => { setLastMutationError(null); setView("raw"); }} />
              ) : null}
              {configQuery.data?.scopes.filter((file) => file.scope === "managed" && file.exists).map((file) => (
                <NavigationRow key={file.filePath} theme={theme} label={file.label} hint={`Read only · ${file.filePath}`}
                  icon="Lock" onPress={() => { setLastMutationError(null); setManagedPath(file.filePath); setView("raw"); }} />
              ))}
              <SettingsAction label="Configuration schema" actionLabel="Refresh schema"
                disabled={isMutating || !configQuery.data}
                onPress={() => refreshSchemaMutation.mutate(location)} />
              {providerId === "opencode" ? (
                <SettingsSwitch label="Show legacy settings" value={showLegacy}
                  onValueChange={(show) => {
                    setShowLegacy(show);
                    setSelectedSection(null);
                  }} />
              ) : null}
            </SettingsCard>
          </SettingsSection>
          {notices.length ? (
            <SettingsSection title="Runtime notes">
              {notices.map((notice) => (
                <Text key={notice.id} style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                  {notice.title}. {notice.message}
                </Text>
              ))}
            </SettingsSection>
          ) : null}
        </>,
      ) : configQuery.isLoading ? <Loading /> : configQuery.isError ? body(
        <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>
          {configQuery.error instanceof Error ? configQuery.error.message : "Failed to load configuration"}
        </Text>,
      ) : view === "raw" && (!scopeReadOnly || managedPath) ? body(
        <RawEditorView
          theme={theme}
          formatLabel={formatLabel}
          scope={rawScope}
          rawState={rawQuery.data}
          draft={rawDraft}
          onDraftChange={setRawDraft}
          isLoading={rawQuery.isLoading}
          isSaving={isMutating}
          saveError={lastMutationError}
          onSave={(draft) => saveRawMutation.mutate({ ...locator, ...draft }, { onSuccess: () => setRawDraft(null) })}
          onReload={() => { setLastMutationError(null); setRawDraft(null); void rawQuery.refetch(); }}
        />,
      ) : body(
        <>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <SafeCodeInput theme={theme} value={searchQuery} onChangeText={setSearchQuery}
              placeholder="Search settings" accessibilityLabel="Search settings"
              style={{ flex: 1, minWidth: 0, minHeight: 44 }} />
            {searchQuery ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => setSearchQuery("")} style={buttonStyle}>
                <Icon name="X" size={18} color={theme.colors.foregroundMuted} />
              </Pressable>
            ) : null}
          </View>
          {readOnly || activeScopeState?.parseErrors.length || lastMutationError ? (
            <View style={{ gap: 4 }}>
              {readOnly ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
                {scopeReadOnly ? "This workspace scope is read-only."
                  : "Read-only preview of native files. Does not include settings that Paseo applies at launch."}
              </Text> : null}
              {activeScopeState?.parseErrors.length ? (
                <NavigationRow theme={theme} label={`Fix syntax in Raw ${formatLabel}`} icon="FileCode" onPress={() => setView("raw")} />
              ) : null}
              {lastMutationError ? <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{lastMutationError}</Text> : null}
            </View>
          ) : null}
          {notices.filter((notice) => notice.severity === "warning" ||
            (mode === "workspace" && notice.id.endsWith("-workspace-trust"))).map((notice) => (
            <Text key={notice.id} style={{
              color: notice.severity === "warning" ? theme.colors.statusWarning : theme.colors.foregroundMuted,
              fontSize: 13,
            }}>{notice.title}</Text>
          ))}
          {view === "form" && !query && !selectedSection ? (
            effectiveTargetId === "cli" ? (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
                Standalone terminal settings. These do not change Paseo agents.
              </Text>
            ) : (
              <SettingsCard>
                <NavigationRow theme={theme} label="Paseo tools, skills & MCP" icon="Layers"
                  hint="Managed separately from the native settings below."
                  onPress={() => setView("paseo")} />
              </SettingsCard>
            )
          ) : null}
          {showIndex ? (
            <SettingsSection title={providerId === "opencode" && effectiveTargetId !== "cli" ? "Customize OpenCode" : "Categories"}>
              <SettingsCard>
                {Array.from(sections.keys(), (section) => (
                  <NavigationRow key={section} theme={theme} label={section} icon={CATEGORY_ICONS[section]}
                    onPress={() => setSelectedSection(section)} />
                ))}
              </SettingsCard>
            </SettingsSection>
          ) : sections.size === 0 ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>No settings match “{searchQuery}”.</Text>
          ) : (
            Array.from(sections, ([section, nodes]) => {
              if (view === "form" && !query && selectedSection && selectedSection !== section) return null;
              const card = (
                <SettingsCard key={section}>
                  {nodes.map((node) => (
                    <SchemaNodeEditor
                      key={node.key}
                      theme={theme}
                      providerId={providerId}
                      formatLabel={formatLabel}
                      node={node}
                      path={[node.key]}
                      searching={Boolean(query)}
                      editingScope={editingScope}
                      isEffectivePreview={readOnly}
                      localRootValues={localValues}
                      effectiveRootValues={formState?.effectiveConfig ?? {}}
                      provenanceMap={formState?.provenance ?? {}}
                      markdownAgents={configQuery.data?.markdownAgents ?? []}
                      isMutating={isMutating}
                      onUpdatePath={(path, value, options) => updateMutation.mutate(
                        { ...locator, jsonPath: [...path], value, createOnly: options?.createOnly },
                        { onSuccess: options?.onSuccess },
                      )}
                      onDeletePath={(path) => deleteMutation.mutate({ ...locator, jsonPath: [...path] })}
                    />
                  ))}
                </SettingsCard>
              );
              return !query && selectedSection === section ? card : (
                <SettingsSection key={section} title={section}>{card}</SettingsSection>
              );
            })
          )}
        </>,
      )}
    </View>
  );
}
