import { join } from "node:path";
import type { ResourceFile, ResourceLocation } from "../../shared/resources";
import { TomlCodec } from "../codecs/toml";
import { readOwnConfigPath } from "../provenance";
import { codexRuleForm, codexRules, exampleArgs, prefixMatches } from "./codex-rules";
import { readDocument, stringList, type Discovery } from "./discovery";
import { containsCredential, field, type FileForm } from "./forms";
import { record } from "./records";

const toml = new TomlCodec();
const choices = ["deny", "ask_user", "allow"];

function geminiRules(text: string) {
  const { data, errors } = toml.parse(text);
  if (errors.length || !Array.isArray(data.rule) || !data.rule.length) throw new Error("Expected a list of [[rule]] entries.");
  return data.rule.map((rule) => {
    if (!record(rule) || !stringList(rule.toolName).length || typeof rule.decision !== "string" || !choices.includes(rule.decision) ||
      typeof rule.priority !== "number" || !Number.isInteger(rule.priority) || rule.priority < 0 || rule.priority > 999) {
      throw new Error("Check each rule’s tool, decision and priority (0 to 999).");
    }
    const simple = typeof rule.toolName === "string" && rule.toolName.trim() && (rule.commandPrefix === undefined ||
      (typeof rule.commandPrefix === "string" && rule.commandPrefix.trim())) && Object.keys(data).length === 1 &&
      Object.keys(rule).every((key) => ["toolName", "decision", "priority", "commandPrefix"].includes(key));
    return { tool: stringList(rule.toolName).join(", "), command: stringList(rule.commandPrefix).join(", "), decision: rule.decision, priority: rule.priority, simple };
  });
}

export function approvalForm(input: ResourceLocation, text: string): FileForm {
  if (input.providerId === "codex") return codexRuleForm(text);
  const rules = text ? geminiRules(text) : [{ tool: "run_shell_command", command: "", decision: "ask_user", priority: 100, simple: true }];
  const fields: FileForm["fields"] = [];
  rules.forEach((rule, i) => {
    if (!rule.simple) throw new Error("Keep advanced policy conditions in the original TOML file.");
    const prefix = rules.length > 1 ? `${i + 1}. ` : "";
    fields.push(field(`toolName${i}`, prefix + "Tool", rule.tool, "Use the exact tool name. * matches every tool.", { required: true }),
      field(`commandPrefix${i}`, prefix + "Command prefix", rule.command, "Optional for shell commands. Empty means the entire tool."),
      field(`decision${i}`, prefix + "Decision", rule.decision, "Deny blocks. Ask user requires confirmation. Allow runs automatically.", { required: true, options: choices }),
      field(`priority${i}`, prefix + "Priority", String(rule.priority), "0–999. Higher wins within your rules. Administrator rules take priority.", { required: true }));
  });
  return { fields, render(values) {
    let next = text;
    rules.forEach((rule, i) => {
      const priority = values[`priority${i}`]!;
      if (!/^\d{1,3}$/.test(priority)) throw new Error("Enter a whole priority from 0 to 999.");
      const toolName = values[`toolName${i}`]!.trim();
      const commandPrefix = values[`commandPrefix${i}`]!.trim();
      const decision = values[`decision${i}`]!;
      if (/\s/.test(toolName) || /[\r\n\0]/.test(commandPrefix)) throw new Error("Use one tool name and a single-line command prefix.");
      if (!text) {
        next = `[[rule]]\ntoolName = ${JSON.stringify(toolName)}\n${commandPrefix ? `commandPrefix = ${JSON.stringify(commandPrefix)}\n` : ""}decision = "${decision}"\npriority = ${Number(priority)}\n`;
        return;
      }
      if (rule.tool !== toolName) next = toml.setPath(next, ["rule", i, "toolName"], toolName);
      if (rule.decision !== decision) next = toml.setPath(next, ["rule", i, "decision"], decision);
      if (rule.priority !== Number(priority)) next = toml.setPath(next, ["rule", i, "priority"], Number(priority));
      if (rule.command !== commandPrefix) next = commandPrefix ? toml.setPath(next, ["rule", i, "commandPrefix"], commandPrefix) : toml.deletePath(next, ["rule", i, "commandPrefix"]);
    });
    geminiRules(next);
    return next;
  } };
}

export async function discoverApprovals(ctx: Discovery) {
  const codex = ctx.driver.id === "codex";
  const folder = codex ? "rules" : "policies";
  const suffix = codex ? ".rules" : ".toml";
  const custom = !codex && stringList(ctx.setting("policyPaths")).length > 0;
  const argv = codex && ctx.location.exampleCommand ? exampleArgs(ctx.location.exampleCommand) : undefined;
  const matches: string[] = [];
  let incomplete = false;
  async function source(dir: string, scope: ResourceFile["scope"], origin: string, active: boolean) {
    for (const entry of await ctx.directory(join(dir, folder))) {
      if (!entry.isFile() || !entry.name.endsWith(suffix)) continue;
      const file = await ctx.add(join(dir, folder, entry.name), scope, origin, { readOnly: scope !== "global" || !active,
        status: active ? "included" : "inactive" });
      if (!file) continue;
      try {
        const text = await readDocument(file.filePath);
        if (!text || containsCredential(text)) throw new Error();
        if (codex) {
          const rules = codexRules(text);
          const summary = rules.map(({ pattern, decision }) => {
            const hit = argv && prefixMatches(pattern, argv);
            if (hit && active) matches.push(decision);
            return `${pattern.map((arg) => Array.isArray(arg) ? `(${arg.join(" or ")})` : arg).join(" ")} → ${decision}${hit ? " · prefix matches" : ""}`;
          });
          file.reason += "\n" + summary.join("\n");
        } else {
          const rules = geminiRules(text);
          file.reason += "\n" + rules.sort((a, b) => b.priority - a.priority).map((rule) =>
            `${rule.tool}${rule.command ? `: ${rule.command}` : ""} → ${rule.decision} · priority ${rule.priority}`).join("\n");
          if (rules.some((rule) => !rule.simple)) {
            file.writable = false;
            file.reason += " · Additional conditions, inspect in source";
          }
        }
      } catch {
        file.writable = false;
        file.reason += " · Check this file: invalid, private or unsupported syntax. No changes allowed.";
        if (active) incomplete = true;
      }
    }
  }
  if (ctx.managed) await source(ctx.managed, "managed", "Administrator rules", true);
  await source(ctx.global, "global", custom ? "Custom policy paths replace this directory" : "Your rules", !custom);
  if (codex) {
    for (const dir of ctx.dirs) {
      const trusted = [dir, ctx.root, ctx.workspace].some((path) => path && readOwnConfigPath(ctx.userSettings, ["projects", path, "trust_level"]) === "trusted");
      await source(join(dir, ".codex"), ctx.scope(dir), trusted ? "Trusted project settings" : "Requires Codex project trust", trusted);
    }
    if (argv) {
      const result = ["forbidden", "prompt", "allow"].find((decision) => matches.includes(decision));
      ctx.notes.push(incomplete ? "Incomplete preview: check unsupported files in Codex." : result ? `Most restrictive matching prefix: ${result}.` : "No matching prefix in the included files. This is not permission to run.");
    }
    ctx.notes.push("Codex checks the most restrictive matching prefix. This preview compares literal arguments only. Project rules require trust. Sandbox settings, shell parsing and administrator requirements can further restrict a command.");
  } else {
    if (ctx.workspace) await source(join(ctx.workspace, ".gemini"), "workspace", "Workspace policies have no effect in Gemini CLI 0.74.1", false);
    ctx.notes.push("Administrator rules outrank user rules. Higher priority wins within a tier. Session and extension policies may also apply. Custom paths are not opened automatically.");
  }
  if (!ctx.workspace && !custom) await ctx.offer(join(ctx.global, folder), "Policy file", "review-commands", (name) => name + suffix, "Your rules · affects every project");
}
