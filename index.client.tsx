import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Action, SidebarRow } from "@getpaseo/plugin/client/ui";
import { ComposerRuntimeSettingsItem, registerWorkspaceSettingsButtons } from "./client/composer-item";
import { GlobalProviderSettingsScreen, ProvidersSettingsHub } from "./client/global-surfaces";
import { normalizeRuntimeId } from "./shared/contracts";

export default function contribute(client: PluginClientContext) {
  const cleanups: Array<() => void | Promise<void>> = [];

  // 1. Global Entry Point: Settings -> Runtime Providers page listing installed runtimes with a Settings button
  cleanups.push(
    client.addSettingsScreen({
      id: "runtime-providers",
      title: "Runtime Providers",
      icon: "SlidersHorizontal",
      Component: ProvidersSettingsHub,
    }),
  );

  // Dedicated screen route for direct navigation (Command Center / slash command / deep links)
  cleanups.push(
    client.addScreen({
      id: "provider-global-settings",
      title: "Runtime settings",
      Component: GlobalProviderSettingsScreen,
    }),
  );
  cleanups.push(
    client.addSidebarHeaderItem({
      id: "runtime-settings",
      title: "Runtime settings",
      Component: ({ currentScreen, openScreen }) => (
        <SidebarRow
          icon="SlidersHorizontal"
          active={currentScreen?.screenId === "provider-global-settings" && currentScreen.params.mode !== "workspace"}
          onPress={() => openScreen({ screenId: "provider-global-settings", params: { mode: "global" } })}
        />
      ),
    }),
  );

  // 2. Workspace Entry Point: Compact setting button beside the runtime controls under the composer text input
  cleanups.push(
    client.addComposerItem({
      id: "runtime-workspace-settings",
      Component: (props) => (
        <ComposerRuntimeSettingsItem
          {...props}
          onOpenCompactSettings={(target) => {
            client.openScreen({
              screenId: "provider-global-settings",
              params: { mode: "workspace", ...target },
            });
          }}
        />
      ),
    }),
  );

  // On compact layouts the composer item lives inside an app-owned sheet that plugins cannot close.
  cleanups.push(registerWorkspaceSettingsButtons(client));
  cleanups.push(client.addNewWorkspaceItem({
    id: "new-workspace-runtime-settings",
    Component: ({ layout }) => layout.compact ? (
      <Action title="Runtime settings" icon="SlidersHorizontal" onPress={() => client.openScreen({
        screenId: "provider-global-settings",
        params: { mode: "workspace" },
      })} />
    ) : null,
  }));

  // 3. Keyboard / Command Center shortcuts for quick access to Global & Workspace settings
  cleanups.push(
    client.addCommandCenterItem({
      id: "open-runtime-global-settings",
      title: "Runtime Provider Settings: Global",
      icon: "Globe",
      keywords: ["runtime", "provider", "config", "settings", "global", "mcp"],
      context: "global",
      onSelect: (ctx) => {
        ctx.openSettings("runtime-providers");
      },
    }),
  );

  cleanups.push(
    client.addCommandCenterItem({
      id: "open-runtime-workspace-settings",
      title: "Runtime Provider Settings: Workspace Overrides",
      icon: "SlidersHorizontal",
      keywords: ["runtime", "provider", "config", "settings", "workspace", "override", "permissions", "mcp"],
      context: "workspace",
      onSelect: (ctx) => {
        ctx.openScreen({
          screenId: "provider-global-settings",
          params: {
            mode: "workspace",
            workspacePath: ctx.workspace.directory,
            workspaceName: ctx.workspace.title ?? ctx.workspace.name,
          },
        });
      },
    }),
  );

  cleanups.push(
    client.addSlashCommand({
      name: "runtime-settings",
      description: "Open runtime configuration overrides for this workspace",
      argumentHint: "[global | installed runtime]",
      context: "workspace",
      onSubmit: (ctx) => {
        const arg = ctx.args.trim().toLowerCase();
        if (arg === "global") {
          ctx.openSettings("runtime-providers");
          return;
        }
        const providerId = normalizeRuntimeId(arg);
        ctx.openScreen({
          screenId: "provider-global-settings",
          params: {
            ...(providerId ? { providerId } : {}),
            mode: "workspace",
            workspacePath: ctx.workspace.directory,
            workspaceName: ctx.workspace.title ?? ctx.workspace.name,
          },
        });
      },
    }),
  );

  return () => {
    for (const cleanup of cleanups) {
      void cleanup();
    }
  };
}
