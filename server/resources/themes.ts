import { join, resolve } from "node:path";
import type { ResourceFile, ResourceLocation } from "../../shared/resources";
import { JsoncCodec } from "../codecs/jsonc";
import { readOwnConfigPath } from "../provenance";
import { definitionFiles } from "./definitions";
import type { Discovery } from "./discovery";
import { containsCredential, field, type FileForm } from "./forms";
import { packageDirectories } from "./packages";
import { json, jsonData, record, records } from "./records";
import { textMateForm } from "./textmate";

// Only these runtimes prefer bundled names over user files. Claude uses a custom: namespace;
// OpenCode overlays custom files on its built-ins. Never expose a bundled palette as a write target.
const builtins: Record<string, Set<string>> = {
  codex: new Set(`ansi base16 base16-eighties-dark base16-mocha-dark base16-ocean-dark base16-ocean-light base16-256
    catppuccin-frappe catppuccin-latte catppuccin-macchiato catppuccin-mocha coldark-cold coldark-dark dark-neon dracula github
    gruvbox-dark gruvbox-light inspired-github 1337 monokai-extended monokai-extended-bright monokai-extended-light monokai-extended-origin
    nord one-half-dark one-half-light solarized-dark solarized-light sublime-snazzy two-dark zenburn`.split(/\s+/)),
  omp: new Set(`dark light alabaster amethyst anthracite basalt birch dark-abyss dark-arctic dark-aurora dark-catppuccin dark-cavern
    dark-celestial dark-copper dark-cosmos dark-cyberpunk dark-dracula dark-eclipse dark-ember dark-equinox dark-forest dark-github
    dark-gruvbox dark-lavender dark-lunar dark-midnight dark-monochrome dark-monokai dark-nebula dark-neon-noir dark-nord dark-ocean
    dark-one dark-poimandres dark-rainforest dark-reef dark-retro dark-rose-pine dark-sakura dark-slate dark-solarized dark-solstice
    dark-starfall dark-sunset dark-swamp dark-synthwave dark-taiga dark-terminal dark-tokyo-night dark-tundra dark-twilight dark-volcanic
    graphite light-arctic light-aurora-day light-canyon light-catppuccin light-cirrus light-coral light-cyberpunk light-dawn light-dunes
    light-eucalyptus light-forest light-frost light-github light-glacier light-gruvbox light-haze light-honeycomb light-lagoon light-lavender
    light-meadow light-mint light-monochrome light-ocean light-one light-opal light-orchard light-paper light-poimandres light-prism
    light-retro light-sand light-savanna light-solarized light-soleil light-sunset light-synthwave light-tokyo-night light-wetland light-zenith
    limestone mahogany marble obsidian onyx pearl porcelain quartz sandstone titanium`.split(/\s+/)),
  gemini: new Set(["ANSI", "ANSI Light", "Atom One", "Ayu", "Ayu Light", "Default", "Default Light", "Dracula", "GitHub", "GitHub Light", "GitHub Colorblind", "GitHub Light Colorblind", "Google Code", "Holiday", "Shades Of Purple", "Solarized Dark", "Solarized Light", "Tokyo Night", "Xcode"]),
};
const gemini = new JsoncCodec("jsonc", false);
const geminiKeys = new Set("text background border ui status Background Foreground LightBlue AccentBlue AccentPurple AccentCyan AccentGreen AccentYellow AccentRed DiffAdded DiffRemoved Comment Gray DarkGray GradientColors".split(" "));

function geminiThemes(data: Record<string, unknown>) {
  const nested = record(data.ui) && record(data.ui.customThemes);
  const prefix = data.type === "custom" ? [] : record(data.customThemes) ? ["customThemes"] : nested ? ["ui", "customThemes"] : [];
  const single = !prefix.length && !Object.values(data).some((entry) => record(entry) && entry.type === "custom") &&
    (data.type === "custom" || typeof data.name === "string" || Object.keys(data).every((key) => geminiKeys.has(key)));
  const entries = single ? [["custom", data] as const] : Object.entries(readOwnConfigPath(data, prefix) as Record<string, unknown>);
  return entries.flatMap(([key, config]) => {
    if (!record(config)) return [];
    const name = typeof config.name === "string" && config.name.trim() ? config.name : key;
    if (!name.trim() || name.trim().length > 50 || /[\r\n]/.test(name) || containsCredential(name)) return [];
    return [{ name, keys: single ? [] : [...prefix, key] }];
  });
}

export async function discoverThemes(ctx: Discovery) {
  const runtime = ctx.driver.id;
  const seen = new Map<string, ResourceFile>();
  ctx.notes.push("Preview colors stored in custom files. Built-in themes stay in the terminal. Editing a theme does not select it or change Paseo, but a terminal already using it may reload the colors.");
  function rank(file: ResourceFile, name: string) {
    const first = seen.get(name);
    if (builtins[runtime]?.has(name)) {
      file.status = "inactive";
      file.writable = false;
      file.reason += " · a built-in theme takes priority";
    } else if (first) {
      file.status = "inactive";
      file.reason += ` · ${first.reason.split(" · ")[0]} takes priority`;
    } else {
      seen.set(name, file);
      if (runtime === "opencode" && name === "system") file.reason += " · a detected terminal palette takes priority";
    }
  }
  if (runtime === "gemini") {
    const home = ctx.env.GEMINI_CLI_HOME || ctx.home;
    const sources = [join(home, ".gemini"), ...(ctx.env.XDG_CONFIG_HOME ? [join(ctx.env.XDG_CONFIG_HOME, "gemini")] : []), join(home, ".config/gemini")];
    const inline = ctx.setting("ui", "customThemes");
    for (const dir of new Set(sources.map((source) => resolve(source)))) {
      const origin = dir === resolve(sources[0]!) ? "Gemini home" : dir === resolve(home, ".config/gemini") ? "Default config folder" : "XDG config folder";
      const files = await records(ctx, join(dir, "theme.json"), "global", origin, (text) => {
        const entries = geminiThemes(jsonData(text, gemini));
        if (!entries.length) throw new Error("Missing theme");
        return entries.map(({ name, keys }) => ({ id: JSON.stringify(keys), label: name }));
      }, "edit");
      for (const file of files.reverse()) {
        rank(file, file.label);
        if (file.status === "included" && record(inline) && Object.hasOwn(inline, file.label)) file.reason += " · overrides the inline theme in settings";
      }
    }
    return;
  }
  const sources: { dir: string; scope: ResourceFile["scope"]; origin: string; plugin?: boolean }[] = [];
  if (runtime === "opencode") {
    for (const dir of ctx.dirs.slice().reverse()) sources.push({ dir: join(dir, ".opencode"), scope: ctx.scope(dir), origin: dir === ctx.workspace ? "This project" : "Parent folder" });
    sources.push({ dir: ctx.global, scope: "global", origin: "Your theme folder" });
  } else if (runtime === "pi") {
    for (const dir of ctx.dirs.slice().reverse()) sources.push({ dir: join(dir, ".pi"), scope: ctx.scope(dir), origin: dir === ctx.workspace ? "This project · trust required" : "Parent project · trust required" });
    sources.push({ dir: ctx.global, scope: "global", origin: "Pi user themes" });
  } else if (runtime === "antigravity") {
    sources.push({ dir: join(ctx.home, ".gemini", "antigravity-cli"), scope: "global", origin: "Antigravity CLI user themes" });
  } else {
    sources.push({ dir: ctx.global, scope: "global", origin: runtime === "omp" ? "Active OMP profile" : "Your theme folder" });
  }
  if (runtime === "claude") {
    for await (const pkg of packageDirectories(ctx)) sources.push({ dir: pkg.root, scope: pkg.scope, origin: `Package: ${pkg.name}`, plugin: true });
  }
  for (const source of sources) {
    for await (const { path, id } of definitionFiles(join(source.dir, "themes"), runtime === "codex" ? ".tmTheme" : ".json", false)) {
      const file = await ctx.add(path, source.scope, source.origin, { label: id, readOnly: source.plugin });
      if (!file) continue;
      file.itemId = "palette";
      if (!source.plugin) rank(file, id);
      else file.status = "conditional";
    }
  }
}

const ansi = "000000 800000 008000 808000 000080 800080 008080 c0c0c0 808080 ff0000 00ff00 ffff00 0000ff ff00ff 00ffff ffffff".split(" ");
const ansiNames = "black red green yellow blue magenta cyan white blackBright redBright greenBright yellowBright blueBright magentaBright cyanBright whiteBright".split(" ");
const rgb = (channels: number[]) => channels.every((n) => n >= 0 && n <= 255) ? "#" + channels.map((n) => n.toString(16).padStart(2, "0")).join("") : undefined;
function terminalColor(index: number) {
  if (!Number.isInteger(index) || index < 0 || index > 255) return;
  if (index < 16) return `#${ansi[index]}`;
  if (index >= 232) return rgb(Array(3).fill(8 + (index - 232) * 10));
  return rgb([36, 6, 1].map((step) => Math.floor((index - 16) / step) % 6).map((n) => n ? 55 + n * 40 : 0));
}

function preview(value: unknown, runtime: string) {
  if (typeof value === "number" && (runtime === "omp" || runtime === "pi")) return terminalColor(value);
  if (typeof value !== "string") return;
  if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(value)) return value;
  if (runtime === "claude" || runtime === "gemini" || runtime === "antigravity") {
    const channels = /^rgb\(\s*(\d{1,3}),\s*(\d{1,3}),\s*(\d{1,3})\s*\)$/.exec(value);
    if (channels) return rgb(channels.slice(1).map(Number));
    const index = /^ansi256\((\d{1,3})\)$/.exec(value);
    if (index) return terminalColor(Number(index[1]));
    return terminalColor(ansiNames.indexOf(value.replace(/^ansi:/, "")));
  }
}

export function themeForm(input: ResourceLocation, file: ResourceFile, text: string): FileForm {
  const runtime = input.providerId;
  if (runtime === "codex") return textMateForm(text);
  const codec = runtime === "gemini" ? gemini : json;
  const data = jsonData(text, codec);
  const selected = runtime === "gemini" ? geminiThemes(data).find(({ keys }) => JSON.stringify(keys) === file.itemId)?.keys : [];
  if (!selected) throw new Error("Choose the theme again.");
  const theme = readOwnConfigPath(data, selected);
  if (!record(theme)) throw new Error("Invalid theme.");
  const roots = runtime === "claude" ? ["overrides"] : runtime === "omp" ? ["colors", "vars", "export", "terminal"]
    : runtime === "opencode" ? ["base", "light", "dark", "defs", "theme"]
      : runtime === "pi" ? ["vars", "colors", "export"] : runtime === "antigravity" ? ["colors", "overrides", "code"] : [...geminiKeys];
  const colors: { path: (string | number)[]; label: string; value: string; hint: string }[] = [];
  function collect(value: unknown, path: (string | number)[]) {
    if (path.length > 12) return;
    if (Array.isArray(value)) { value.forEach((v, i) => collect(v, [...path, i])); return; }
    if (record(value)) {
      for (const [key, child] of Object.entries(value)) {
        if (/^[\w.$-]{1,72}$/.test(key) && !["constructor", "__proto__", "prototype"].includes(key)) collect(child, [...path, key]);
      }
      return;
    }
    const hex = preview(value, runtime);
    if (!hex) return;
    const label = (runtime === "claude" ? path.slice(1) : path).join(" · ");
    const hint = value === hex ? "" : `Approximation of ${value}. Changing it saves a hex color.`;
    colors.push({ path: [...selected!, ...path], label, value: hex, hint });
  }
  for (const root of roots) collect(theme[root], [root]);
  if (!colors.length) throw new Error("No direct palette colors in this file. References stay in the source.");
  return {
    fields: colors.map(({ label, value, hint }, index) => field(String(index), label, value, hint)),
    render(values) {
      let next = text;
      for (const [index, color] of colors.entries()) {
        const value = values[index]!;
        if (value === color.value) continue;
        if (!/^#[a-f\d]{6}$/i.test(value) && !(runtime === "opencode" && /^#(?:[\da-f]{3,4}|[\da-f]{8})$/i.test(value)) &&
          !(runtime === "claude" && /^#[\da-f]{3}$/i.test(value))) throw new Error(`Use a hex color such as #457ACC for ${color.label}.`);
        next = codec.setPath(next, color.path, value);
      }
      return next;
    },
  };
}
