import { basename, join } from "node:path";
import type { ResourceFile, ResourceLocation } from "../../shared/resources";
import { JsoncCodec } from "../codecs/jsonc";
import { YamlCodec } from "../codecs/yaml";
import { type Discovery, inspectPath, readDocument } from "./discovery";
import { containsCredential, field, type FileForm } from "./forms";
import { json, jsonData, record } from "./records";
import { actionLabel, claudeActions, ompActions, piActions } from "./shortcut-actions";

const yaml = new YamlCodec();
const modifiers = ["ctrl", "alt", "shift", "super"];
const aliases = new Map(Object.entries({ control: "ctrl", opt: "alt", option: "alt", meta: "alt", cmd: "super", command: "super", win: "super" }));
const reserved = new Set(["ctrl+c", "ctrl+d", "ctrl+m", "ctrl+[", "ctrl+i", "ctrl+h"]);
const special = new Set("enter escape tab space backspace delete home end pageup pagedown left right up down".split(" "));
const addId = "new";
const invalid = "Check the shortcut syntax. Use a key like Ctrl+K or Shift+Enter.";

/** Normalize for comparison only. Keep the spelling used in the terminal file. */
function chord(value: string, claude: boolean) {
  if (!value || value.length > 128 || value !== value.trim() || !claude && /\s/.test(value)) throw new Error(invalid);
  return value.toLowerCase().split(" ").map((stroke) => {
    const mods = new Set<string>();
    let key = stroke;
    while (key.length > 1 && key.includes("+")) {
      const end = key.indexOf("+");
      const raw = key.slice(0, end);
      const mod = claude ? aliases.get(raw) ?? raw : raw;
      if (!modifiers.includes(mod) || mods.has(mod)) throw new Error(invalid);
      mods.add(mod);
      key = key.slice(end + 1);
    }
    if (key === "esc") key = "escape";
    if (key === "return") key = "enter";
    if (!/^[!-~]$/.test(key) && !special.has(key) && !(claude ? /^(?:wheelup|wheeldown)$/ : /^(?:insert|clear|f[1-9]|f1[0-2])$/).test(key)) throw new Error(invalid);
    if (!claude && mods.size === 1 && mods.has("shift") && "!@#$%^&*()_+{}|:<>?~".includes(key)) return key;
    return [...modifiers.filter((mod) => mods.has(mod)), key].join("+");
  }).join(" ");
}

interface Binding {
  id: string;
  action: string;
  context: string;
  keys: string[];
  disabled: boolean;
  block?: number;
}

function claudeBindings(text: string): Binding[] {
  const data = jsonData(text);
  if (!Object.hasOwn(data, "bindings") && !Object.keys(data).length) return [];
  if (!Array.isArray(data.bindings)) throw new Error("Expected a bindings array.");
  const result: Binding[] = [];
  for (const [index, block] of data.bindings.entries()) {
    if (!record(block) || typeof block.context !== "string" || !Object.hasOwn(claudeActions, block.context) || !record(block.bindings)) throw new Error("Invalid binding block.");
    for (const [key, action] of Object.entries(block.bindings)) {
      if (action !== null && (typeof action !== "string" || !/^[a-zA-Z]+:[a-zA-Z0-9:_-]+$/.test(action) || containsCredential(action))) throw new Error("Invalid action.");
      chord(key, true);
      result.push({ id: `${index}:${key}`, block: index, action: action ?? "", context: block.context, keys: [key], disabled: action === null });
    }
  }
  return result;
}

function piBindings(text: string): Binding[] {
  const data = jsonData(text);
  const result: Binding[] = [];
  for (const [action, raw] of Object.entries(data)) {
    if (action === "$schema") continue;
    if (!piActions.includes(action)) throw new Error("Unsupported Pi keybinding action.");
    const keys = typeof raw === "string" ? [raw] : raw;
    if (!Array.isArray(keys) || keys.some((key) => typeof key !== "string")) throw new Error("Expected a shortcut or list of shortcuts.");
    for (const key of keys) chord(key, false);
    const context = action.startsWith("tui.editor.") ? "Editor" : action.startsWith("tui.input.") ? "Input"
      : action.startsWith("tui.select.") ? "Lists" : action.startsWith("tui.altScreen.") ? "Transcript" : "Application";
    result.push({ id: action, action, context, keys, disabled: keys.length === 0 });
  }
  return result;
}

function ompBindings(text: string, legacy = false): Binding[] {
  const parsed = legacy ? { data: jsonData(text, new JsoncCodec()), errors: [] } : yaml.parse(text);
  if (parsed.errors.length) throw new Error("Invalid keybindings file.");
  const result: Binding[] = [];
  for (const [action, raw] of Object.entries(parsed.data)) {
    if (!ompActions.includes(action)) throw new Error("Unsupported or legacy OMP action.");
    const keys = typeof raw === "string" ? [raw] : raw;
    if (!Array.isArray(keys) || keys.some((key) => typeof key !== "string")) throw new Error("Expected a shortcut or list of shortcuts.");
    for (const key of keys) chord(key, false);
    const context = action.startsWith("app.") ? "Application" : action.startsWith("tui.editor.") ? "Editor" : action.startsWith("tui.input.") ? "Input" : "Lists";
    result.push({ id: action, action, context, keys, disabled: keys.length === 0 });
  }
  return result;
}

async function ompPath(directory: string) {
  for (const name of ["keybindings.yml", "keybindings.yaml", "keybindings.json"]) {
    const path = join(directory, name);
    if (await inspectPath(path)) return path;
  }
  return join(directory, "keybindings.yml");
}

export async function discoverShortcuts(ctx: Discovery) {
  const claude = ctx.driver.id === "claude";
  const pi = ctx.driver.id === "pi";
  ctx.notes.push("These are terminal shortcuts, not Paseo shortcuts. Disable leaves a key or action unbound. Reset removes just this override so the underlying binding can return.");
  if (pi) {
    const path = join(ctx.global, "keybindings.json");
    const file = await ctx.add(path, "global", "Pi user keybindings", { create: true });
    if (!file) return;
    ctx.files.pop();
    try {
      const bindings = piBindings(await readDocument(path) ?? "");
      const owners = new Map<string, ResourceFile>();
      for (const binding of bindings) {
        const keys = binding.keys.join(", ");
        const row = { ...file, label: `${actionLabel(binding.action)} · ${keys || "Disabled"}`,
          itemId: binding.id, group: binding.context, reason: `Pi user keybindings · ${binding.context} · ${binding.action}` };
        ctx.files.push(row);
        for (const key of binding.keys) {
          const normalized = chord(key, false);
          const other = owners.get(normalized);
          if (other) {
            other.reason += ` · Duplicate shortcut: ${normalized}`;
            row.reason += ` · Duplicate shortcut: ${normalized}`;
          }
          owners.set(normalized, row);
        }
      }
      if (file.writable) ctx.files.push({ ...file, itemId: addId, label: "Add shortcut", exists: false, status: "new", reason: "Pi user keybindings · keybindings.json" });
    } catch {
      ctx.notes.push("Pi user keybindings: check keybindings.json for invalid actions or shortcuts. No changes were made.");
    }
    ctx.notes.push("Pi custom keybindings replace the default keys for an action. Run /reload in Pi to apply changes.");
    return;
  }
  const owners = new Map<string, ResourceFile>();
  const overrides = new Map<string, ResourceFile>();
  const root = join(ctx.home, ctx.env.PI_CONFIG_DIR || ".omp");
  const defaultDir = join(root, "agent");
  const profile = (ctx.env.OMP_PROFILE ?? ctx.env.PI_PROFILE)?.trim();
  const named = !claude && profile && ctx.global === join(root, "profiles", profile, "agent");
  for (const dir of named ? [ctx.global, defaultDir] : [ctx.global]) {
    const inherited = dir !== ctx.global;
    let path: string;
    try { path = claude ? join(dir, "keybindings.json") : await ompPath(dir); }
    catch { ctx.notes.push("Skipped a linked or inaccessible shortcut file."); continue; }
    const legacy = !claude && path.endsWith(".json");
    const source = claude ? "Claude Code" : inherited || !named ? "Default profile" : "Active profile";
    const file = await ctx.add(path, "global", source, { create: !inherited, readOnly: inherited || legacy });
    if (!file) continue;
    ctx.files.pop();
    let bindings: Binding[];
    try {
      const text = await readDocument(path) ?? "";
      bindings = claude ? claudeBindings(text) : ompBindings(text, legacy);
    } catch { ctx.notes.push(`${source}: check ${basename(path)} for malformed, duplicate or legacy entries. No changes were made.`); continue; }
    if (legacy) ctx.notes.push("OMP migrates its older JSON keymap at startup. This file is read-only here.");
    for (const binding of bindings) {
      const keys = binding.keys.join(", ");
      const action = binding.action;
      const label = action ? `${action.startsWith("command:") ? "/" + action.slice(8) : actionLabel(action)} · ${keys || "Disabled"}` : `${keys} · Disabled`;
      const row = { ...file, label, itemId: binding.id, group: binding.context, reason: `${source} · ${binding.context} · ${action || "No action"}` };
      ctx.files.push(row);
      const override = overrides.get(action);
      if (inherited && override) {
        row.status = "inactive";
        row.reason += " · overridden in the active profile";
        override.details = `Reset restores ${keys || "the disabled binding"} from ${path}.`;
        continue;
      }
      if (!claude && !inherited) overrides.set(action, row);
      for (const key of binding.keys) {
        const normalized = chord(key, claude);
        const id = (claude ? binding.context + ":" : "") + normalized;
        const other = owners.get(id);
        if (other) {
          if (other !== row) other.reason += ` · Duplicate shortcut: ${normalized}`;
          row.reason += ` · Duplicate shortcut: ${normalized}`;
        }
        owners.set(id, row);
      }
    }
    if (file.writable) ctx.files.push({ ...file, itemId: addId, label: "Add shortcut", exists: false, status: "new", reason: `${source} · ${basename(path)}` });
  }
}

function actionField(key: string, choices: string[], selected = "", context?: string) {
  const options = ["", ...choices];
  if (selected && !options.includes(selected)) options.push(selected);
  return field(key, "Action", selected, "Choose what the terminal should do.", { required: true, options,
    optionLabels: Object.fromEntries(choices.map((action) => [action, `${actionLabel(action)} (${action})`])),
    when: context ? { key: "context", values: [context] } : undefined,
  });
}

function piForm(file: ResourceFile, text: string): FileForm {
  const all = piBindings(text);
  const current = all.find((row) => row.id === file.itemId);
  const bound = new Set(all.map(({ id }) => id));
  return {
    fields: [
      ...(!current ? [actionField("action", piActions.filter((id) => !bound.has(id)))] : []),
      field("mode", "Shortcut behavior", current?.disabled ? "Disable" : "Assign",
        "A custom shortcut replaces the action’s existing keys. Reset restores Pi’s built-in keys.",
        { options: current ? ["Assign", "Disable", "Reset"] : ["Assign", "Disable"] }),
      field("keys", "Shortcuts", current?.keys.join("\\n"), "One Pi key per line, such as Ctrl+Shift+N.", {
        required: true, multiline: true, when: { key: "mode", values: ["Assign"] },
      }),
    ],
    render(values) {
      const action = current?.action ?? values.action!;
      if (values.mode === "Reset") return json.deletePath(text, [action]);
      const keys = values.mode === "Disable" ? [] : values.keys!.split(/\\r?\\n/).map((value) => value.trim());
      const taken = new Set(all.filter((row) => row !== current).flatMap((row) => row.keys.map((key) => chord(key, false))));
      for (const key of keys) {
        const normalized = chord(key, false);
        if (taken.has(normalized)) throw new Error(`${key} is already assigned. Choose a different shortcut.`);
        taken.add(normalized);
      }
      return json.setPath(text, [action], keys.length === 1 ? keys[0] : keys);
    },
  };
}

function ompForm(file: ResourceFile, text: string): FileForm {
  const all = ompBindings(text);
  const current = all.find((row) => row.id === file.itemId);
  const bound = new Set(all.map(({ id }) => id));
  return {
    fields: [
      ...(!current ? [actionField("action", ompActions.filter((id) => !bound.has(id)))] : []),
      field("mode", "Shortcut behavior", current?.disabled ? "Disable" : "Assign", "A custom shortcut replaces the action’s existing keys. Reset restores the inherited or built-in shortcuts.", { options: current ? ["Assign", "Disable", "Reset"] : ["Assign", "Disable"] }),
      field("keys", "Shortcuts", current?.keys.join("\n"), "One per line. For example, Ctrl+P or Alt+Shift+P.", { required: true, multiline: true, when: { key: "mode", values: ["Assign"] } }),
    ],
    render(values) {
      const action = current?.action ?? values.action!;
      if (values.mode === "Reset") return yaml.deletePath(text, [action]);
      const keys = values.mode === "Disable" ? [] : values.keys!.split(/\r?\n/).map((value) => value.trim());
      const taken = new Set(all.filter((row) => row !== current).flatMap((row) => row.keys.map((key) => chord(key, false))));
      for (const key of keys) {
        const normalized = chord(key, false);
        if (taken.has(normalized)) throw new Error(`${key} is already assigned. Choose a different shortcut.`);
        taken.add(normalized);
      }
      return yaml.setPath(text, [action], keys.length === 1 ? keys[0] : keys);
    },
  };
}

function claudeForm(file: ResourceFile, text: string): FileForm {
  const all = claudeBindings(text);
  const current = all.find((row) => row.id === file.itemId);
  const context = current?.context;
  const contexts = Object.keys(claudeActions);
  const command = "Run a slash command";
  const disable = "Disable this key";
  const reset = "Reset to default";
  const selected = current?.disabled ? disable : current?.action.startsWith("command:") ? command : current?.action;
  const choices = context ? [context] : contexts;
  const fields = context ? [] : [field("context", "Context", "Chat", "Where the shortcut applies.", {
    options: contexts, optionLabels: { Chat: "Chat · Main prompt", Global: "Global · Anywhere in Claude Code" },
  })];
  for (const name of choices) {
    const actions = claudeActions[name]!;
    const options = [...(current ? [reset] : []), disable, ...actions, ...(name === "Chat" || selected === command ? [command] : [])];
    const item = actionField(`action.${name}`, options, selected, context ? undefined : name);
    item.hint = "Disable unbinds the key. Reset removes the override.";
    for (const label of [command, disable, reset]) delete item.optionLabels![label];
    fields.push(item);
  }
  if (!context || context === "Chat" || selected === command) fields.push(field("command", "Command name", selected === command ? current?.action.slice(8) : "", "Enter the name without /, for example compact. This editor never runs it.", {
    required: true, when: { key: `action.${context ?? "Chat"}`, values: [command] },
  }));
  fields.push(field("key", "Shortcut", current?.keys[0], "For example, ctrl+e. Separate successive keys with a space, as in ctrl+k ctrl+s.", {
    required: true, when: current ? { key: `action.${context}`, values: fields[0]!.options!.filter((option) => option !== reset) } : undefined,
  }));
  return {
    fields,
    render(values) {
      const name = context ?? values.context!;
      const choice = values[`action.${name}`]!;
      const path = current && ["bindings", current.block!, "bindings", current.keys[0]!];
      if (choice === reset) return json.deletePath(text, path!);
      const key = values.key!.trim();
      const id = chord(key, true);
      if (reserved.has(id.split(" ")[0]!)) throw new Error("This key is reserved by Claude Code. Choose a different shortcut.");
      if (all.some((row) => row !== current && row.context === name && chord(row.keys[0]!, true) === id)) throw new Error(`Already assigned in ${name}. Choose another shortcut or reset the other binding.`);
      if (choice === command && (!/^[a-zA-Z0-9:_-]+$/.test(values.command!) || containsCredential(values.command!))) throw new Error("Enter a command name without arguments.");
      if (choice.startsWith("permissionPrompt:") && (!/^(ctrl|alt)\+/.test(id) || choice.endsWith(":reportUnwanted") && !id.split(" ").every((part) => /(?:^|\+)[a-z]$/.test(part)))) throw new Error("Use Ctrl or Alt with a letter for permission prompts.");
      const action = choice === disable ? null : choice === command ? `command:${values.command}` : choice;
      const data = jsonData(text);
      const blocks = Array.isArray(data.bindings) ? data.bindings : [];
      const index = current?.block ?? blocks.findIndex((block) => block.context === name);
      if (index < 0) {
        const block = { context: name, bindings: { [key]: action } };
        return blocks.length ? json.setPath(text, ["bindings", blocks.length], block) : json.setPath(text, ["bindings"], [block]);
      }
      const next = path && current.keys[0] !== key ? json.deletePath(text, path) : text;
      return json.setPath(next, ["bindings", index, "bindings", key], action);
    },
  };
}

export function shortcutForm(input: ResourceLocation, file: ResourceFile, text: string) {
  return input.providerId === "claude" ? claudeForm(file, text) : input.providerId === "pi" ? piForm(file, text) : ompForm(file, text);
}
