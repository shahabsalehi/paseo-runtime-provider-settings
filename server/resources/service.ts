import { homedir } from "node:os";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { MASKED_SECRET } from "../../shared/contracts";
import { resourceSections, type NativeDocument, type ResourceFile, type ResourceLocation } from "../../shared/resources";
import { atomicWriteText, CONFIG_CHANGED, revisionOf, serializeWrite } from "../atomic-fs";
import type { ProviderCatalogService } from "../drivers/catalog";
import type { AllowedWorkspaceResolver } from "../workspace-guard";
import { Discovery, maxDocumentBytes, readDocument } from "./discovery";
import { discoverInstructions } from "./instructions";
import { containsCredential, renderForm, skillForm, type FieldValues, type FileForm } from "./forms";
import { discoverLanguageServers, languageServerForm } from "./language-servers";
import { approvalForm, discoverApprovals } from "./approvals";
import { discoverHooks, hookForm } from "./hooks";
import { discoverInventory } from "./inventory";
import { discoverPrompts, promptForm } from "./prompts";
import { discoverThemes, themeForm } from "./themes";
import { discoverShortcuts, shortcutForm } from "./shortcuts";
import { agentForm, discoverAgents } from "./agents";
import { commandForm, discoverCommands } from "./commands";
import { discoverRules, ruleForm } from "./rules";
import { discoverMcp, mcpForm } from "./mcp";
import { discoverModels, modelForm } from "./models";
import { recordView } from "./records";
import { discoverSkills } from "./skills";

type Selection = ResourceLocation & { filePath: string };
type Edit = Selection & { revision: string; fields?: FieldValues };

function fileForm(input: ResourceLocation, file: ResourceFile, text: string): FileForm | undefined {
  switch (input.kind) {
    case "skills": return skillForm(input, file, text);
    case "agents": return agentForm(input, file, text);
    case "commands": return commandForm(input, text);
    case "rules": return ruleForm(input, file, text);
    case "mcp": return mcpForm(input, file, text);
    case "models": return modelForm(file, text);
    case "lsp": return languageServerForm(file, text);
    case "approvals": return approvalForm(input, text);
    case "hooks": return hookForm(input, file, text);
    case "prompts": return promptForm(input, file, text);
    case "themes": return themeForm(input, file, text);
    case "shortcuts": return shortcutForm(input, file, text);
  }
}

function fileRevision(file: ResourceFile, text: string | null) {
  return revisionOf(file.itemId === undefined ? file.filePath : `${file.filePath}\0${file.itemId}`, text);
}

function describe(input: ResourceLocation, file: ResourceFile, text: string | null): NativeDocument {
  if (file.itemId !== undefined) {
    // File containers may hold credentials in arbitrary other records. Never return their original text.
    const revision = fileRevision(file, text);
    if (!file.writable && input.kind !== "themes") return { file, content: file.reason, revision, references: [] };
    try {
      const fields = fileForm(input, file, text ?? "")!.fields;
      return { file, fields, content: file.exists ? recordView(fields) : "", revision, references: [] };
    } catch (error) {
      const content = input.kind === "themes" ? "No editable colors found. Check the theme’s format and direct color values."
        : error instanceof Error ? error.message : "Check the source file.";
      return { file: { ...file, writable: false }, content, revision, references: [] };
    }
  }
  const masked = text && containsCredential(text);
  const content = masked ? MASKED_SECRET : text ?? "";
  let fields;
  if (!masked && file.writable) {
    try { fields = fileForm(input, file, content)?.fields; }
    catch (error) {
      file = { ...file, writable: false, reason: `Fix this file at its source. ${error instanceof Error ? error.message : "Invalid file."}` };
    }
  }
  return {
    file: masked ? { ...file, writable: false, reason: "Possible credential detected. Remove it in the source file to edit here." } : file,
    content, fields,
    revision: fileRevision(file, text),
    references: [...new Set(Array.from(content.matchAll(/(?:^|\s)@([^\s`]+\.(?:md|txt|markdown))(?=\s|$|[,.)])/gim), (match) => match[1]!))],
  };
}

export class ResourceService {
  private readonly deps: {
    catalog: ProviderCatalogService; workspaceGuard: AllowedWorkspaceResolver;
    home?: string; env?: NodeJS.ProcessEnv; backupDir?: string;
  };

  constructor(deps: ResourceService["deps"]) { this.deps = deps; }

  async list(input: ResourceLocation, context?: PluginHandlerContext) {
    const driver = this.deps.catalog.getDriver(input.providerId);
    const providers = resourceSections[input.kind].providers;
    if (providers && !providers.includes(driver.id)) throw new Error("This customization is not available for this runtime.");
    const installed = await this.deps.catalog.discover(context);
    if (!installed.some((item) => item.driver === driver)) throw new Error("This runtime is not available on the host.");
    const workspace = input.workspacePath ? await this.deps.workspaceGuard.resolveWorkspace(input.workspacePath, context) : undefined;
    const ctx = new Discovery(input, driver, this.deps.home ?? homedir(), this.deps.env ?? process.env, workspace);
    await ctx.loadSettings();
    switch (input.kind) {
      case "instructions": await discoverInstructions(ctx); break;
      case "skills": await discoverSkills(ctx); break;
      case "agents": await discoverAgents(ctx); break;
      case "commands": await discoverCommands(ctx); break;
      case "rules": await discoverRules(ctx); break;
      case "mcp": await discoverMcp(ctx); break;
      case "models": await discoverModels(ctx); break;
      case "lsp": await discoverLanguageServers(ctx); break;
      case "approvals": await discoverApprovals(ctx); break;
      case "hooks": await discoverHooks(ctx); break;
      case "inventory": await discoverInventory(ctx); break;
      case "prompts": await discoverPrompts(ctx); break;
      case "themes": await discoverThemes(ctx); break;
      case "shortcuts": await discoverShortcuts(ctx); break;
    }
    return { files: ctx.files, notes: ctx.notes, creator: ctx.creator };
  }

  private async resolve(input: Selection, context?: PluginHandlerContext) {
    const { files } = await this.list(input, context);
    const file = input.newName && !input.filePath ? files.find((item) => !item.exists && item.label === input.newName)
      : files.find((item) => item.filePath === input.filePath && item.itemId === input.itemId);
    if (!file && input.newName && !input.filePath) throw new Error("That name is unavailable. Open the existing file or choose another name.");
    if (!file) throw new Error("This file is unavailable. Reload the list and choose a native file.");
    return file;
  }

  async open(input: Selection, context?: PluginHandlerContext) {
    const file = await this.resolve(input, context);
    const metadataOnly = file.itemId !== undefined && !file.writable && input.kind !== "themes";
    return describe(input, file, metadataOnly ? null : await readDocument(file.filePath));
  }

  private prepare(input: Edit, file: ResourceFile, previous: string | null, raw?: string) {
    if (!file.writable || fileRevision(file, previous) !== input.revision) throw new Error(CONFIG_CHANGED);
    const item = file.itemId !== undefined;
    if (!item && previous && containsCredential(previous)) throw new Error("Remove credentials from the source file first.");
    const form = fileForm(input, file, previous ?? "");
    const content = form && input.fields ? renderForm(form, input.fields) : !item && !form ? raw : undefined;
    if (content === undefined) throw new Error("Review the current changes before saving.");
    if (!item && (containsCredential(content) || content.includes(MASKED_SECRET))) throw new Error("Keep credentials outside this file. No changes were saved.");
    if (content.includes("\0") || Buffer.byteLength(content) > maxDocumentBytes) throw new Error("Use plain text up to 512 KiB.");
    const view = item ? recordView(form!.fields, input.fields) : content;
    if (raw !== undefined && raw !== view) throw new Error("Review the current changes before saving.");
    return { content, view };
  }

  async preview(input: Edit, context?: PluginHandlerContext) {
    const file = await this.resolve(input, context);
    if (!file.writable) throw new Error("This source is read-only here.");
    return this.prepare(input, file, await readDocument(file.filePath)).view;
  }

  async save(input: Edit & { content: string }, context?: PluginHandlerContext) {
    const selected = await this.resolve(input, context);
    if (!selected.writable) throw new Error("This source is read-only here.");
    await serializeWrite(selected.filePath, async () => {
      // Repeat discovery inside the queue. A profile, workspace, or alias may have changed.
      const file = await this.resolve(input, context);
      const previous = await readDocument(file.filePath);
      const { content } = this.prepare(input, file, previous, input.content);
      if (content === previous) return;
      await atomicWriteText(file.filePath, content, {
        previous, backupDir: this.deps.backupDir, mode: file.scope === "workspace" ? 0o644 : 0o600,
      });
    });
    // A remap can rename a chord, and a reset removes it. Re-list rather than reopening an obsolete ID.
    if (input.kind === "shortcuts") return null;
    return this.open({ ...input, newName: undefined, filePath: selected.filePath, itemId: selected.itemId }, context);
  }
}
