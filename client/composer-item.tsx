import type { AgentRef, PluginButtonRegistration, PluginClientContext, PluginComposer, PluginComposerItemProps } from "@getpaseo/plugin/client";
import {
  useAgent,
  useAgents,
  useComposer,
  useComposers,
  useRpc,
  useWorkspace,
} from "@getpaseo/plugin/client";
import { Action, Modal } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { listRuntimeActionsRpc, normalizeRuntimeId } from "../shared/contracts";
import { ProviderSettingsEditor } from "./editor";

type WorkspaceTarget = { directory: string; name: string; id?: string };
type CompactSettingsTarget = { providerId: string; workspacePath?: string; workspaceName?: string; workspaceId?: string };

function AgentComposerProbe({
  agentRef,
  targetComposer,
  onResolved,
}: {
  agentRef: AgentRef;
  targetComposer: PluginComposer;
  onResolved: (match: WorkspaceTarget) => void;
}) {
  const composers = useComposers({ agentId: agentRef.id });
  const agent = useAgent(agentRef);
  const workspace = useWorkspace(agent?.workspace ?? "");

  const directory = composers[0] === targetComposer ? workspace?.directory || agent?.cwd : undefined;
  const name = workspace?.title || workspace?.name || directory?.split(/[\\/]/).pop() || "Workspace";

  useEffect(() => {
    if (directory) onResolved({ directory, name, id: agent?.workspace?.id });
  }, [agent?.workspace, directory, name, onResolved]);

  return null;
}

function RunningAgentWorkspaceResolver({
  targetComposer,
  onResolved,
}: {
  targetComposer: PluginComposer;
  onResolved: (match: WorkspaceTarget) => void;
}) {
  const agentRefs = useAgents();
  return (
    <>
      {agentRefs.map((ref) => (
        <AgentComposerProbe
          key={ref.id}
          agentRef={ref}
          targetComposer={targetComposer}
          onResolved={onResolved}
        />
      ))}
    </>
  );
}

/**
 * Composer toolbar control mounted beside the runtime's model/mode/thinking controls under the prompt input.
 * Uses a dialog on wide layouts, where composer items sit outside the Agent settings sheet.
 */
export function ComposerRuntimeSettingsItem({
  theme, layout, host, onOpenCompactSettings,
}: PluginComposerItemProps & { onOpenCompactSettings: (target: CompactSettingsTarget) => void }) {
  const composer = useComposer();
  const paseoProviderId = composer.agent.provider;
  const providerId = normalizeRuntimeId(paseoProviderId ?? "");
  const listActions = useRpc(listRuntimeActionsRpc);
  const actions = useQuery({
    queryKey: ["providerSettings.actions", host.id],
    queryFn: () => listActions({}),
    enabled: Boolean(providerId),
  });
  const provider = actions.data?.find((entry) => entry.id === providerId);

  const [modalOpen, setModalOpen] = useState(false);
  const [agentTarget, setAgentTarget] = useState<{
    composer: PluginComposer;
    workspace: WorkspaceTarget;
  } | null>(null);
  const resolveAgentTarget = useCallback((workspace: WorkspaceTarget) => {
    setAgentTarget({ composer, workspace });
  }, [composer]);
  // The host SDK does not expose a workspace identity for draft composers.
  const resolvedTarget = agentTarget?.composer === composer ? agentTarget.workspace : null;
  if (!provider) return null;
  const providerLabel = providerId === "omp" ? "OMP" : provider.label;

  return (
    <>
      {composer.context === "agent" ? (
        <RunningAgentWorkspaceResolver
          targetComposer={composer}
          onResolved={resolveAgentTarget}
        />
      ) : null}

      <Action
        title={`${providerLabel} Settings`}
        icon="SlidersHorizontal"
        onPress={() => layout.compact
          ? onOpenCompactSettings({ providerId, workspacePath: resolvedTarget?.directory, workspaceName: resolvedTarget?.name, workspaceId: resolvedTarget?.id })
          : setModalOpen(true)}
      />

      {modalOpen ? (
        <Modal title={`${providerLabel} workspace settings`} open onOpenChange={setModalOpen}>
          <Modal.Content scrollable={false} style={{ flex: 1, minHeight: 580 }} contentContainerStyle={{ padding: 0, gap: 0 }}>
            <ProviderSettingsEditor
              key={`${host.id}:${providerId}`}
              hostId={host.id}
              providerId={providerId}
              launchProviderId={paseoProviderId ?? undefined}
              mode="workspace"
              workspacePath={resolvedTarget?.directory}
              workspaceName={resolvedTarget?.name}
              theme={theme}
              compact={false}
            />
          </Modal.Content>
        </Modal>
      ) : null}
    </>
  );
}

export function registerWorkspaceSettingsButtons(client: PluginClientContext) {
  const buttons = new Map<string, PluginButtonRegistration>();
  let stopped = false;
  let release: (() => Promise<void>) | undefined;

  function add(id: string) {
    if (buttons.has(id)) return;
    buttons.set(id, client.addHeaderButton({
      id: "runtime-settings",
      workspaceId: id,
      button: {
        title: "Workspace runtime settings",
        icon: "SlidersHorizontal",
        behavior: {
          kind: "action",
          onPress: () => client.openScreen({
            screenId: "provider-global-settings",
            params: { mode: "workspace", workspaceId: id },
          }),
        },
      },
    }));
  }

  function remove(id: string) {
    buttons.get(id)?.remove();
    buttons.delete(id);
  }

  void client.paseo.workspaces.list({ subscribe: {} }).then(({ subscription }) => {
    if (stopped) return subscription.release();
    release = () => subscription.release();
    subscription.subscribe({
      snapshot: ({ entries }) => {
        const ids = new Set(entries.map(({ id }) => id));
        for (const id of buttons.keys()) if (!ids.has(id)) remove(id);
        for (const id of ids) add(id);
      },
      update: (message) => {
        if (message.type !== "workspace_update") return;
        const update = message.payload;
        if (update.kind === "remove") remove(update.id);
        else add(update.workspace.id);
      },
    });
  }).catch((error) => { if (!stopped) console.error("Runtime Settings workspace list unavailable", error); });

  return async () => {
    stopped = true;
    for (const id of buttons.keys()) remove(id);
    await release?.();
  };
}
