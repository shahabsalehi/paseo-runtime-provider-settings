import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Loading, ScrollView, SettingsAction, SettingsCard, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  listResourcesRpc, openResourceRpc, previewResourceRpc, resourceSections, saveResourceRpc,
  type NativeDocument, type ResourceFile, type ResourceLocation,
} from "../shared/resources";
import { SafeCodeInput } from "./code-input";
import { FileFields } from "./file-fields";
import { NavigationRow } from "./navigation-row";
import { ThemePalette } from "./theme-palette";

const scopeNames = {
  global: "All projects", parent: "Parent folder", workspace: "Shared project", private: "Personal project file", managed: "Organization",
};

function fileHint(file: ResourceFile) {
  return [scopeNames[file.scope], !file.writable && "Read only", file.status === "inactive" && "Skipped",
    !file.exists && "Created on save"].filter(Boolean).join(" · ");
}

function ChangePreview({ theme, before, after }: { theme: PluginTheme; before: string; after: string }) {
  const left = before.split("\n");
  const right = after.split("\n");
  let first = 0;
  while (first < left.length && left[first] === right[first]) first++;
  let tail = 0;
  while (tail < Math.min(left.length, right.length) - first && left[left.length - tail - 1] === right[right.length - tail - 1]) tail++;
  const block = (lines: string[]) => lines.slice(first, lines.length - tail).join("\n") || "(empty)";
  return (
    <SettingsSection title={`Changes from line ${first + 1}`}>
      <SettingsCard>
        <View style={{ padding: 14, gap: 8 }}>
          <Text style={{ color: theme.colors.foregroundMuted }}>Before</Text>
          <Text selectable style={{ color: theme.colors.foreground }}>{block(left)}</Text>
          <Text style={{ color: theme.colors.accent }}>After</Text>
          <Text selectable style={{ color: theme.colors.foreground }}>{block(right)}</Text>
        </View>
      </SettingsCard>
    </SettingsSection>
  );
}

export function ResourceEditor({ location, provider, hostId, theme, compact, inSettings, onBack, onWorkspace, onGlobal }: {
  location: ResourceLocation; provider: string; hostId: string; theme: PluginTheme; compact: boolean; inSettings: boolean;
  onBack(): void; onWorkspace(): void; onGlobal(): void;
}) {
  const [folder, setFolder] = useState("");
  const [checkFolder, setCheckFolder] = useState("");
  const [opened, setDocument] = useState<NativeDocument>();
  const [draft, setDraft] = useState("");
  const [review, setReview] = useState<string>();
  const [name, setName] = useState("");
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [filter, setFilter] = useState("");
  const list = useRpc(listResourcesRpc);
  const open = useRpc(openResourceRpc);
  const save = useRpc(saveResourceRpc);
  const preview = useRpc(previewResourceRpc);
  const client = useQueryClient();
  const example = location.kind === "rules";
  const command = location.kind === "approvals" && location.providerId === "codex";
  const request = { ...location, folder: !example && !command && checkFolder || undefined,
    examplePath: example && checkFolder || undefined, exampleCommand: command && checkFolder || undefined };
  const files = useQuery({
    queryKey: ["providerSettings.files", hostId, request], queryFn: () => list(request), gcTime: 0, retry: false,
  });
  const file = opened?.file;
  const dirty = Boolean(opened && (draft !== opened.content || opened.fields?.some((item) =>
    edits[item.key] !== undefined && edits[item.key] !== item.value)));
  const creator = files.data?.creator;
  const newName = file && !file.exists && creator && file.label === name ? name : undefined;
  const reviewing = review !== undefined;
  const section = resourceSections[location.kind];
  function show(next: NativeDocument | null) {
    setDocument(next ?? undefined);
    setDraft(next?.content ?? "");
    if (!next) setFilter("");
    setMessage("");
    setReview(undefined);
    setEdits({});
  }
  const check = useMutation({
    gcTime: 0,
    mutationFn: () => preview({ ...request, filePath: file!.filePath, itemId: file!.itemId, newName, fields: edits, revision: opened!.revision }),
    onSuccess: (content) => { setReview(content); setMessage(""); },
  });
  const operation = useMutation({
    gcTime: 0,
    mutationFn: (action: { filePath: string; itemId?: string; newName?: string; changes?: { content: string; revision: string; fields?: Record<string, string> } }) => {
      const target = { ...request, filePath: action.filePath, itemId: action.itemId, newName: action.newName };
      return action.changes ? save({ ...target, ...action.changes }) : open(target);
    },
    onSuccess: (next, action) => {
      show(next);
      if (!action.changes) return;
      setName("");
      setMessage(next ? "Saved. Start a new session to pick up changes." : "Saved. Check the updated terminal shortcuts below.");
      void files.refetch();
      void client.invalidateQueries({ queryKey: ["providerSettings.state", hostId] });
    },
  });
  function editField(key: string, value: string) {
    setEdits((prev) => {
      if (location.kind === "shortcuts" && key === "context") return { context: value, key: prev.key ?? "" };
      return { ...prev, [key]: value };
    });
    setMessage("");
    check.reset();
    operation.reset();
  }
  const busy = operation.isPending || check.isPending;
  const error = operation.error ?? check.error ?? files.error;
  function back() {
    if (busy) return;
    if (reviewing) { setReview(undefined); return; }
    if (dirty) { setMessage("Save your changes or discard the draft before leaving."); return; }
    if (opened) { setDocument(undefined); setMessage(""); operation.reset(); check.reset(); return; }
    onBack();
  }
  const muted = { color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 19 };
  const padding = compact ? 12 : 18;
  const layout = { padding, gap: 14 };
  const rows = files.data?.files ?? [];
  const shortcut = location.kind === "shortcuts";
  const term = filter.trim().toLowerCase();
  const groups = new Map<string, ResourceFile[]>();
  const missing: ResourceFile[] = [];
  for (const entry of rows) {
    if (!entry.exists) { missing.push(entry); continue; }
    if (term && !`${entry.label} ${entry.group} ${entry.reason}`.toLowerCase().includes(term)) continue;
    const group = entry.group ?? (location.kind === "instructions" ? "File order" : entry.itemId !== undefined ? "Entries" : "Available files");
    const items = groups.get(group);
    if (items) items.push(entry);
    else groups.set(group, [entry]);
  }
  const content = (
    <>
      {error ? <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{error.message}</Text> : null}
      {message ? <Text accessibilityRole="alert" style={{ color: dirty ? theme.colors.statusWarning : theme.colors.accent }}>{message}</Text> : null}
      {opened && file ? (
        <>
          <View style={{ gap: 4 }}>
            <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>{fileHint(file)}</Text>
            <Text selectable style={muted}>{file.filePath}</Text>
            <Text style={muted}>{file.reason}</Text>
          </View>
          {file.details && !reviewing ? (
            <SettingsCard>
              <Text selectable style={{ padding: 14, color: theme.colors.foreground, lineHeight: 21 }}>{file.details}</Text>
            </SettingsCard>
          ) : null}
          {reviewing && location.kind === "hooks" ? (
            <Text style={{ color: theme.colors.statusWarning }}>This changes what the runtime can run automatically. Check the event and command before saving.</Text>
          ) : null}
          {reviewing && location.kind === "approvals" ? (
            <Text style={{ color: theme.colors.statusWarning }}>Check the exact match and decision. Allow can run a tool without asking in every project.</Text>
          ) : null}
          {reviewing ? (
            <ChangePreview theme={theme} before={opened.content} after={review} />
          ) : opened.fields && location.kind === "themes" ? (
            <ThemePalette theme={theme} fields={opened.fields} values={edits} editable={file.writable && !busy} onChange={editField} />
          ) : opened.fields ? (
            <FileFields theme={theme} fields={opened.fields} values={edits} disabled={busy} onChange={editField} />
          ) : file.writable ? (
            <SafeCodeInput multiline monospace theme={theme} accessibilityLabel="File contents" editable={!busy}
              value={draft} onChangeText={(text) => { setDraft(text); setMessage(""); operation.reset(); }}
              placeholder="For example: Run the tests before changing shared code."
              style={{ minHeight: 220, maxHeight: 440, textAlignVertical: "top" }} />
          ) : draft === file.reason ? null : <Text selectable style={{ color: theme.colors.foreground }}>{draft || "Empty file"}</Text>}
          {opened.references.length ? (
            <SettingsSection title="References on disk · not opened">
              {opened.references.map((name) => <Text key={name} selectable style={muted}>@{name}</Text>)}
            </SettingsSection>
          ) : null}
          <SettingsCard>
            {file.writable && (reviewing ? (
              <>
                <SettingsAction label={`Only ${file.label} will change`} actionLabel="Save file" disabled={busy}
                  onPress={() => operation.mutate({ filePath: file.filePath, itemId: file.itemId, newName,
                    changes: { content: review, revision: opened.revision, fields: opened.fields ? edits : undefined } })} />
                <SettingsAction label="Return to the draft" actionLabel="Keep editing" disabled={busy} onPress={back} />
              </>
            ) : (
              <SettingsAction label="Check the changes before saving" actionLabel="Review changes" disabled={!dirty || busy}
                onPress={() => { if (opened.fields) check.mutate(); else setReview(draft); setMessage(""); }} />
            ))}
            {!reviewing ? <SettingsAction label="Read the latest file from disk" actionLabel={dirty ? "Discard draft" : "Reload"}
              disabled={busy} onPress={() => { check.reset(); operation.mutate({ filePath: file.filePath, itemId: file.itemId, newName }); }} /> : null}
          </SettingsCard>
        </>
      ) : (
        <>
          <Text style={muted}>{section.hint} {location.kind === "instructions" ? "Select one file to read or edit. Imports stay as text." : "Select an entry to see its source and details."}</Text>
          {!location.workspacePath && ((location.kind === "mcp" && location.providerId === "claude") ||
            (location.kind === "prompts" && location.providerId === "gemini")) ? (
            <SettingsCard>
              <NavigationRow theme={theme} label="Choose a workspace" hint={location.kind === "prompts"
                ? "Gemini’s default replacement lives in the project’s .gemini/system.md." : "Claude Code stores shared servers at the project root."}
                icon="FolderGit2" onPress={onWorkspace} />
            </SettingsCard>
          ) : null}
          {shortcut && location.workspacePath ? (
            <SettingsCard>
              <NavigationRow theme={theme} label="Edit my shortcuts" hint="Terminal keymaps belong to your personal settings." icon="Keyboard" onPress={onGlobal} />
            </SettingsCard>
          ) : null}
          {(location.kind === "models" || location.kind === "approvals" || location.kind === "themes") && location.workspacePath ? (
            <SettingsCard>
              <NavigationRow theme={theme} label={location.kind === "approvals" ? "Edit my rules" : location.kind === "themes" ? "Edit global themes" : "Edit global definitions"}
                hint={location.kind === "approvals" ? "Project and administrator policies are read-only." : location.kind === "themes"
                  ? "Open your personal theme folder." : "OMP stores providers in the active profile, not in this project."}
                icon="Settings2" onPress={onGlobal} />
            </SettingsCard>
          ) : null}
          {creator ? (
            <SettingsCard>
              <View style={{ padding: 14, gap: 6 }}>
                <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>New {creator.label.toLowerCase()}</Text>
                <Text selectable style={muted}>{creator.directory}</Text>
                <SafeCodeInput theme={theme} accessibilityLabel={`New ${creator.label.toLowerCase()} name`} value={name}
                  onChangeText={(text) => { setName(text); operation.reset(); }} editable={!busy} placeholder={`e.g. ${creator.example}`} />
              </View>
              <SettingsAction label="Created on first save" actionLabel={`Create ${creator.label.toLowerCase()}`} disabled={busy || !name.trim()}
                onPress={() => operation.mutate({ filePath: "", newName: name })} />
            </SettingsCard>
          ) : null}
          {command || example || (location.kind === "instructions" && location.providerId === "gemini" && location.workspacePath) ? (
            <SettingsCard>
              <View style={{ padding: 12 }}>
                <SafeCodeInput theme={theme} accessibilityLabel={command ? "Example command" : example ? "Example file path" : "Subfolder"}
                  value={folder} onChangeText={setFolder} placeholder={command ? "e.g. git status" : example ? "e.g. src/app.ts" : "e.g. src/api"} />
              </View>
              <SettingsAction label={command ? "Compare prefixes without running anything" : example ? "Try a path without opening it" : "On-demand guidance"}
                actionLabel={command ? "Check command" : example ? "Check path" : "Check folder"}
                onPress={() => setCheckFolder(folder.trim())} />
            </SettingsCard>
          ) : null}
          {files.isLoading || busy ? <Loading /> : null}
          {!busy && files.data ? (
            <>
              {shortcut && rows.length > 8 ? (
                <SafeCodeInput theme={theme} accessibilityLabel="Find a shortcut" placeholder="Find an action, key or context"
                  value={filter} onChangeText={setFilter} style={{ minHeight: 44 }} />
              ) : null}
              {groups.size ? Array.from(groups, ([group, existing]) => (
                <SettingsSection key={group} title={group}>
                  <SettingsCard>
                    {existing.map((entry, index) => <NavigationRow key={`${entry.filePath}:${entry.itemId ?? ""}`} theme={theme} label={`${index + 1}. ${entry.label}`}
                      icon={entry.writable ? "FileText" : "Lock"} hint={`${fileHint(entry)}\n${entry.reason}`}
                      onPress={() => operation.mutate({ filePath: entry.filePath, itemId: entry.itemId })} />)}
                  </SettingsCard>
                </SettingsSection>
              )) : <Text style={{ color: theme.colors.foreground }}>{term ? "No matching shortcuts." : shortcut ? "No custom shortcuts found." : "No files found here yet."}</Text>}
              {missing.length ? (
                <SettingsSection title={shortcut ? "New binding" : "Create a file"}>
                  <SettingsCard>
                    {missing.map((entry) => <NavigationRow key={entry.filePath} theme={theme} icon="Plus" label={entry.label}
                      hint={`${fileHint(entry)}\n${entry.reason}`} onPress={() => operation.mutate({ filePath: entry.filePath, itemId: entry.itemId })} />)}
                  </SettingsCard>
                </SettingsSection>
              ) : null}
              {files.data.notes.map((note, i) => <Text key={i} style={muted}>{note}</Text>)}
            </>
          ) : null}
          <SettingsAction label="Check for changes on disk" actionLabel="Refresh files" disabled={busy || files.isFetching}
            onPress={() => { operation.reset(); void files.refetch(); }} />
        </>
      )}
    </>
  );
  return (
    <View style={{ flex: inSettings ? undefined : 1, minHeight: 0, backgroundColor: theme.colors.surface0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: padding, minHeight: 60,
        borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
        <Pressable accessibilityRole="button" accessibilityLabel={reviewing ? "Back to draft" : file ? "Back to files" : "Back to settings"}
          onPress={back} style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
          <Icon name="ArrowLeft" size={18} color={theme.colors.foreground} />
        </Pressable>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>{provider} · {location.workspacePath ? "Workspace" : "Global"}</Text>
          <Text accessibilityRole="header" style={{ color: theme.colors.foreground, fontSize: 16, fontWeight: "700" }}>
            {reviewing ? "Review changes" : file?.label ?? section.title}
          </Text>
        </View>
      </View>
      {inSettings ? <View style={layout}>{content}</View> : (
        <ScrollView key={reviewing ? "review" : file?.filePath ?? "list"} style={{ flex: 1 }} keyboardShouldPersistTaps="handled"
          contentContainerStyle={layout}>{content}</ScrollView>
      )}
    </View>
  );
}
