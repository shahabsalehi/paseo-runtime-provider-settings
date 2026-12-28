import { join } from "node:path";
import { MASKED_SECRET } from "../../shared/contracts";
import type { ResourceFile, ResourceLocation } from "../../shared/resources";
import { JsoncCodec } from "../codecs/jsonc";
import { TomlCodec } from "../codecs/toml";
import type { Discovery } from "./discovery";
import { field, type FileForm } from "./forms";
import { json, jsonData, record, records, validId } from "./records";

const variable = /^(?:Bearer )?\$\{[a-zA-Z_][a-zA-Z0-9_]*\}$/;
const transport = (value: Record<string, unknown>) => value.type ?? (value.command ? "stdio" : value.serverUrl || value.url ? "http" : undefined);

function servers(data: Record<string, unknown>, key = "mcpServers"): Record<string, unknown> {
  const map = data[key];
  if (map === undefined) return {};
  if (!record(map)) throw new Error("Expected a server map.");
  return map;
}

export async function discoverMcp(ctx: Discovery) {
  const runtime = ctx.driver.id;
  const omp = runtime === "omp";
  const creator = { label: "Server", example: "project-docs",
    validate: (id: string) => runtime === "pi" ? /^[A-Za-z0-9_-]{1,128}$/.test(id) : validId(id) };
  ctx.notes.push("Paseo supplies session tools separately. Saving here does not connect, start, approve or test a server.");
  async function source(path: string, scope: ResourceFile["scope"], origin: string, writable: boolean, key = "mcpServers") {
    const listed = await records(ctx, path, scope, origin, (text) => {
      const data = key === "mcp_servers" ? new TomlCodec().parse(text).data : jsonData(text, key === "mcp" ? new JsoncCodec() : json);
      return Object.entries(servers(data, key)).map(([id, value]) => {
        const item = record(value) ? value : {};
        const type = transport(item);
        const overrideOnly = runtime === "pi" && record(value) && !["command", "url", "type"].some((property) => Object.hasOwn(item, property));
        const supported = typeof type === "string" &&
          (runtime === "pi" ? ["stdio", "http", "streamable-http"].includes(type)
            : runtime === "antigravity" ? ["stdio", "http"].includes(type)
              : ["stdio", "http", "sse", ...(!omp ? ["ws"] : [])].includes(type));
        const editable = supported || overrideOnly && scope === "workspace";
        return { id, reason: overrideOnly ? "Project override only" : supported ? String(type) : "Imported or unsupported transport",
          readOnly: !creator.validate(id) || !editable,
          status: item.disabled === true || item.enabled === false ? "inactive" as const : "included" as const };
      });
    }, writable ? creator : undefined);
    for (const file of listed) {
      const other = ctx.files.find((candidate) => candidate !== file && candidate.itemId === file.itemId);
      if (other) file.reason += " · Another source also defines this ID. Values stay separate.";
    }
  }
  if (runtime === "pi") {
    for (const dir of ctx.dirs.slice().reverse()) {
      await source(join(dir, ".pi/mcp.json"), ctx.scope(dir), dir === ctx.workspace ? "This project" : "Inherited project", true);
    }
    await source(join(ctx.global, "mcp.json"), "global", "Pi user MCP servers", !ctx.workspace);
    ctx.notes.push("Pi project entries require project trust. Override-only entries change the matching user server without copying its credentials.");
    return;
  }
  if (runtime === "antigravity") {
    await source(join(ctx.global, "mcp_config.json"), "global", "Antigravity global MCP servers", !ctx.workspace);
    for (const dir of ctx.dirs.slice().reverse()) {
      await source(join(dir, ".agents/mcp_config.json"), ctx.scope(dir),
        dir === ctx.workspace ? "This project · trust required" : "Inherited project · trust required", true);
    }
    ctx.notes.push("Workspace MCP servers stay blocked until Antigravity trusts the project. This editor never connects or approves a server.");
    return;
  }
  if (!omp && !ctx.workspace) {
    ctx.notes.push("Claude Code shares servers through .mcp.json at the project root. Choose a workspace. Personal account settings are not opened.");
    return;
  }
  if (!omp) {
    const root = ctx.root!;
    await source(join(root, ".mcp.json"), ctx.scope(root), "Claude project servers", root === ctx.workspace);
    if (root !== ctx.workspace) ctx.notes.push("Open the registered project root to edit its shared servers.");
    return;
  }
  const ws = ctx.workspace;
  if (ws) await source(join(ws, ".omp/mcp.json"), "workspace", "OMP project servers", true);
  await source(join(ctx.global, "mcp.json"), "global", "Active OMP profile", !ws);
  await source(join(ctx.global, ".mcp.json"), "global", "Profile compatibility file", false);
  if (!ws) return;
  for (const path of [".omp/.mcp.json", "mcp.json", ".mcp.json", ".claude/.mcp.json", ".claude/mcp.json", ".codex/config.toml",
    "opencode.json", "opencode.jsonc", ".opencode/opencode.json", ".opencode/opencode.jsonc"]) {
    const key = path.endsWith(".toml") ? "mcp_servers" : path.includes("opencode") ? "mcp" : "mcpServers";
    await source(join(ws, path), "workspace", `Imported source: ${path}`, false, key);
  }
}

function references(value: unknown) {
  if (!record(value)) return "";
  return Object.entries(value).map(([key, val]) => `${key}=${typeof val === "string" && variable.test(val) ? val : MASKED_SECRET}`).join("\n");
}

function readReferences(lines: string, previous: unknown) {
  const result: Record<string, string> = Object.create(null);
  for (const line of lines.split(/\r?\n/).filter(Boolean)) {
    const [key = "", ...rest] = line.split("=");
    const value = rest.join("=");
    if (!/^[\w-]+$/.test(key) || Object.hasOwn(result, key)) throw new Error("Use one unique NAME=${VARIABLE} per line.");
    const old = record(previous) && Object.hasOwn(previous, key) ? previous[key] : undefined;
    if (variable.test(value)) result[key] = value;
    else if (value === MASKED_SECRET && typeof old === "string") result[key] = old;
    else throw new Error("Use environment references such as ${API_KEY}, not literal credentials.");
  }
  return result;
}

function safeAddress(url: string, ws: boolean) {
  if (/^\$\{\w+\}$/.test(url)) return true;
  try {
    const parsed = new URL(url.replace(/\$\{\w+\}/g, "example"));
    return !parsed.username && !parsed.password && !parsed.search && !parsed.hash &&
      (ws ? /^(ws|wss):$/ : /^https?:$/).test(parsed.protocol);
  } catch { return false; }
}

export function mcpForm(input: ResourceLocation, file: ResourceFile, text: string): FileForm {
  const data = jsonData(text);
  const id = file.itemId!;
  const map = servers(data);
  const item = Object.hasOwn(map, id) ? map[id] : {};
  if (!record(item)) throw new Error("Invalid server definition.");
  const type = transport(item);
  const antigravity = input.providerId === "antigravity";
  const pi = input.providerId === "pi";
  const remoteTypes = input.providerId === "claude" ? ["http", "sse", "ws"]
    : pi ? ["http", "streamable-http"] : antigravity ? ["http"] : ["http", "sse"];
  const addressKey = typeof item.serverUrl === "string" ? "serverUrl" : typeof item.url === "string" ? "url" : antigravity ? "serverUrl" : "url";
  const overrideOnly = pi && !["command", "url", "type"].some((property) => Object.hasOwn(item, property));
  if (overrideOnly) {
    return {
      fields: [field("enabled", "Enabled", item.enabled === false ? "No" : "Yes", "A project override changes only the matching user server.", { options: ["Yes", "No"] })],
      render(values) {
        const updated = { ...item, enabled: values.enabled === "Yes" };
        const next = json.setPath(text, ["mcpServers", id], updated);
        mcpForm(input, file, next);
        return next;
      },
    };
  }
  const local = { key: "type", values: ["stdio"] };
  const remote = { key: "type", values: remoteTypes };
  const args = Array.isArray(item.args) && item.args.every((arg) => typeof arg === "string") ? item.args : [];
  if (item.args !== undefined && (!Array.isArray(item.args) || args.length !== item.args.length || args.some((a) => /[\r\n]/.test(a)))) {
    throw new Error("Cannot edit this argument list safely.");
  }
  const oldAddress = item.serverUrl ?? item.url;
  if (typeof oldAddress === "string" && !safeAddress(oldAddress, type === "ws") ||
    /(?:--?(?:api[-_]?key|token|password|secret|auth)|\b(?:api[-_]?key|token|password|secret|authorization)[:=]|Bearer\s+|\bsk-[\w-]{12,}|:\/\/[^/\s:]+:[^/\s]+@)/i.test([item.command, ...args].join(" "))) {
    throw new Error("Use environment references instead of credentials in the address or command.");
  }
  if (item.command && (item.serverUrl || item.url)) throw new Error("Choose one transport in the source file first.");
  const fields = [
    field("type", "Transport", type, "Choose stdio for a command or a network transport for a URL. This editor never connects.",
      { required: true, options: type ? [String(type)] : ["", "stdio", ...remoteTypes] }),
    field("command", "Command", item.command, "Executable only. Put its arguments below.", { required: true, when: local }),
    field("args", "Arguments", args.join("\n"), "One argument per line. Spaces inside a line stay together.", { multiline: true, when: local }),
    field("env", "Environment", references(item.env), "One NAME=${VARIABLE} per line. Hidden values are preserved in place.", { multiline: true, when: local }),
    field(addressKey, "Server URL", oldAddress, "Use an endpoint or ${SERVER_URL}. Keep credentials out of the URL.", { required: true, when: remote }),
    field("headers", "Request headers", references(item.headers), "One per line, for example Authorization=Bearer ${TOKEN}.", { multiline: true, when: remote }),
    ...(antigravity ? [
      field("disabled", "Disabled", item.disabled === true ? "Yes" : "No", "Keep this server configured without connecting.", { options: ["No", "Yes"] }),
      field("timeoutSeconds", "Timeout (seconds)", String(item.timeoutSeconds ?? ""), "Antigravity applies this to server startup and tool calls."),
    ] : []),
  ];
  return { fields, render(values) {
    const isLocal = values.type === "stdio";
    const refs = isLocal ? "env" : "headers";
    const address = isLocal ? "command" : addressKey;
    const destination = values[address]!.trim();
    if (!isLocal && !safeAddress(destination, values.type === "ws")) throw new Error("Enter a URL without credentials, parameters or fragments.");
    if (/\r|\n/.test(destination)) throw new Error("Use one line for the command or URL.");
    if (destination !== item[address] && (references(item[refs]).includes(MASKED_SECRET) || item.headersHelper || item.auth || item.oauth)) {
      throw new Error("Cannot move private authentication to a different destination.");
    }
    const updated: Record<string, unknown> = { ...item, type: values.type, [address]: destination };
    if (isLocal && values.args !== args.join("\n")) updated.args = values.args ? values.args.split(/\r?\n/) : [];
    if (values[refs] !== references(item[refs])) updated[refs] = readReferences(values[refs] ?? "", item[refs]);
    if (antigravity) {
      const timeout = values.timeoutSeconds?.trim();
      if (timeout && (!/^\d+$/.test(timeout) || Number(timeout) < 1 || !Number.isSafeInteger(Number(timeout)))) {
        throw new Error("Use a positive whole number for Antigravity's server timeout.");
      }
      updated.disabled = values.disabled === "Yes";
      if (timeout) updated.timeoutSeconds = Number(timeout);
      else delete updated.timeoutSeconds;
    }
    const next = json.setPath(text, ["mcpServers", id], updated);
    mcpForm(input, file, next);
    return next;
  } };
}
