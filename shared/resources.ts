import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { ProfileNameSchema } from "./contracts";

const kind = z.enum(["instructions", "skills", "agents", "commands", "rules", "mcp", "models", "lsp", "approvals", "hooks", "inventory", "prompts", "themes", "shortcuts"]);
export type ResourceKind = z.infer<typeof kind>;

export const resourceSections: Record<ResourceKind, {
  title: string; icon: string; hint: string; search: string; providers?: string[];
}> = {
  instructions: {
    title: "Instructions", icon: "BookOpen", hint: "What the agent should know about your work.",
    search: "guidance context AGENTS.md CLAUDE.md GEMINI.md",
  },
  skills: {
    title: "Skills", icon: "Sparkles", hint: "Reusable instructions for specific tasks.",
    search: "SKILL.md .agents shared packages",
  },
  agents: {
    title: "Custom agents", icon: "Bot", hint: "Define a specialist and choose what it can do.",
    search: "subagent sub-agent agents/*.toml developer_instructions prompt model tools",
  },
  commands: {
    title: "Slash commands", icon: "Terminal", hint: "Save a prompt you can run by typing /.",
    search: "commands templates arguments prompts .toml", providers: ["claude", "gemini", "omp", "opencode", "pi"],
  },
  rules: {
    title: "Guidance rules", icon: "ListChecks", hint: "See which guidance applies to a file path.",
    search: "path glob paths rules/*.md RULES.md mdc sticky alwaysApply", providers: ["claude", "omp", "antigravity"],
  },
  mcp: {
    title: "MCP server files", icon: "Plug", hint: "Define a local command or remote tool server.",
    search: ".mcp.json mcpServers transport http sse stdio", providers: ["claude", "omp", "pi", "antigravity"],
  },
  models: {
    title: "Models and providers", icon: "Boxes", hint: "Enter a provider ID or provider/model to add a model to the active profile.",
    search: "models.yml models.yaml endpoints api modelRoles custom provider", providers: ["omp"],
  },
  lsp: {
    title: "Language servers", icon: "Code", hint: "See which file supplies each code intelligence setting.",
    search: "lsp.json lsp.yml lsp.yaml fileTypes rootMarkers diagnostics", providers: ["omp"],
  },
  approvals: {
    title: "Tool approval rules", icon: "ShieldCheck", hint: "Review when a tool can run, must ask or is blocked.",
    search: "permissions execpolicy prefix_rule .rules policies .toml decision priority", providers: ["codex", "gemini"],
  },
  hooks: {
    title: "Hooks and workflows", icon: "Workflow", hint: "See what can run automatically and what you start yourself.",
    search: "hooks.json lifecycle scripts workflows events matcher", providers: ["claude", "codex", "gemini", "omp", "antigravity"],
  },
  inventory: {
    title: "Plugin inventory", icon: "Puzzle", hint: "Find where tools, extensions and skills come from. Read only.",
    search: "plugins packages marketplace modules custom tools extensions manifests installed disabled",
  },
  prompts: {
    title: "System prompts and styles", icon: "FileText", hint: "See what replaces the default instructions and what adds to them.",
    search: "output-styles outputStyle system.md system_template.md append_system.md title_system.md model-instructions model_instructions_file GEMINI_SYSTEM_MD",
    providers: ["claude", "omp", "gemini", "codex"],
  },
  themes: {
    title: "Terminal themes", icon: "Palette", hint: "Preview and edit custom colors without switching themes.",
    search: "theme.json themes/*.json tmTheme TextMate syntax highlight palette colors colours terminal appearance",
  },
  shortcuts: {
    title: "Terminal shortcuts", icon: "Keyboard", hint: "Assign, disable or reset a shortcut in this runtime. Paseo’s shortcuts stay the same.",
    search: "keyboard hotkeys keybindings.json keybindings.yml keymap keys chord context remap", providers: ["claude", "omp", "pi"],
  },
};

const location = {
  providerId: z.string(), workspacePath: z.string().optional(), profileName: ProfileNameSchema.optional(),
  kind, folder: z.string().max(512).optional(), newName: z.string().max(128).optional(), examplePath: z.string().max(512).optional(),
  itemId: z.string().optional(), exampleCommand: z.string().max(512).optional(),
};
const resourceLocation = z.object(location);
export type ResourceLocation = z.infer<typeof resourceLocation>;
const file = z.object({
  itemId: z.string().optional(), details: z.string().optional(), group: z.string().optional(),
  filePath: z.string(), label: z.string(), scope: z.enum(["global", "parent", "workspace", "private", "managed"]),
  exists: z.boolean(), writable: z.boolean(), reason: z.string(),
  status: z.enum(["included", "conditional", "inactive", "new"]),
});
export type ResourceFile = z.infer<typeof file>;
const listing = z.object({
  files: z.array(file), notes: z.array(z.string()),
  creator: z.object({ directory: z.string(), label: z.string(), example: z.string() }).optional(),
});
const field = z.object({
  key: z.string(), label: z.string(), value: z.string(), hint: z.string(), options: z.array(z.string()).optional(),
  optionLabels: z.record(z.string(), z.string()).optional(),
  multiline: z.boolean().optional(), required: z.boolean().optional(),
  when: z.object({ key: z.string(), values: z.array(z.string()) }).optional(),
});
export type ResourceField = z.infer<typeof field>;
const opened = z.object({
  file, content: z.string(), revision: z.string(), references: z.array(z.string()),
  fields: z.array(field).optional(),
});
export type NativeDocument = z.infer<typeof opened>;
export const listResourcesRpc = defineRpc({
  name: "provider-settings.list-resources", input: resourceLocation, output: listing,
});
export const openResourceRpc = defineRpc({
  name: "provider-settings.open-resource", input: z.object({ ...location, filePath: z.string() }), output: opened,
});
const edit = z.object({
  ...location, filePath: z.string(), revision: z.string().min(1),
  fields: z.record(z.string(), z.string().max(524288)).optional(),
});
export const previewResourceRpc = defineRpc({
  name: "provider-settings.preview-resource", input: edit, output: z.string(),
});
export const saveResourceRpc = defineRpc({
  name: "provider-settings.save-resource", input: edit.extend({ content: z.string().max(524288) }), output: opened.nullable(),
});
