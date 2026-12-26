import { join } from "node:path";
import { MASKED_SECRET } from "../../shared/contracts";
import type { ResourceFile, ResourceLocation } from "../../shared/resources";
import { JsoncCodec } from "../codecs/jsonc";
import { TomlCodec } from "../codecs/toml";
import type { Discovery } from "./discovery";
import { field, type FileForm } from "./forms";
import { json, jsonData, record, records, validId } from "./records";

const variable = /^(?:Bearer )?\$\{[a-zA-Z_][a-zA-Z0-9_]*\}$/;
const transport = (value: Record<string, unknown>) => value.type ?? (value.command ? "stdio" : value.url ? "http" : undefined);

function servers(data: Record<string, unknown>, key = "mcpServers"): Record<string, unknown> {
  const map = data[key];
  if (map === undefined) return {};
  if (!record(map)) throw new Error("Expected a server map.");
  return map;
}

export async function discoverMcp(ctx: Discovery) {
  const omp = ctx.driver.id === "omp";
  const creator = { label: "Server", example: "project-docs" };
  ctx.notes.push("Paseo supplies session tools separately. Saving here does not connect, start, approve or test a server.");
  if (!omp && !ctx.workspace) {
    ctx.notes.push("Claude Code shares servers through .mcp.json at the project root. Choose a workspace. Personal account settings are not opened.");
    return;
  }
  async function source(path: string, scope: ResourceFile["scope"], origin: string, writable: boolean, key = "mcpServers") {
    const listed = await records(ctx, path, scope, origin, (text) => {
      const data = key === "mcp_servers" ? new TomlCodec().parse(text).data : jsonData(text, key === "mcp" ? new JsoncCodec() : json);
      return Object.entries(servers(data, key)).map(([id, value]) => {
        const type = record(value) ? transport(value) : undefined;
        const supported = typeof type === "string" && ["stdio", "http", "sse", ...(!omp ? ["ws"] : [])].includes(type);
        return { id, reason: supported ? String(type) : "Imported or unsupported transport", readOnly: !validId(id) || !supported };
      });
    }, writable ? creator : undefined);
    for (const file of listed) {
      const other = ctx.files.find((candidate) => candidate !== file && candidate.itemId === file.itemId);
      if (other) file.reason += " · Another source also defines this ID. Values stay separate.";
    }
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
  const remoteTypes = input.providerId === "claude" ? ["http", "sse", "ws"] : ["http", "sse"];
  const local = { key: "type", values: ["stdio"] };
  const remote = { key: "type", values: remoteTypes };
  const args = Array.isArray(item.args) && item.args.every((arg) => typeof arg === "string") ? item.args : [];
  if (item.args !== undefined && (!Array.isArray(item.args) || args.length !== item.args.length || args.some((a) => /[\r\n]/.test(a)))) {
    throw new Error("Cannot edit this argument list safely.");
  }
  if ((typeof item.url === "string" && !safeAddress(item.url, type === "ws")) ||
    /(?:--?(?:api[-_]?key|token|password|secret|auth)|\b(?:api[-_]?key|token|password|secret|authorization)[:=]|Bearer\s+|\bsk-[\w-]{12,}|:\/\/[^/\s:]+:[^/\s]+@)/i.test([item.command, ...args].join(" "))) {
    throw new Error("Use environment references instead of credentials in the address or command.");
  }
  if (item.command && item.url) throw new Error("Choose one transport in the source file first.");
  const fields = [
    field("type", "Transport", type, "Choose stdio for a command or a network transport for a URL. This editor never connects.",
      { required: true, options: type ? [String(type)] : ["", "stdio", ...remoteTypes] }),
    field("command", "Command", item.command, "Executable only. Put its arguments below.", { required: true, when: local }),
    field("args", "Arguments", args.join("\n"), "One argument per line. Spaces inside a line stay together.", { multiline: true, when: local }),
    field("env", "Environment", references(item.env), "One NAME=${VARIABLE} per line. Hidden values are preserved in place.", { multiline: true, when: local }),
    field("url", "Server URL", item.url, "Use an endpoint or ${SERVER_URL}. Keep credentials out of the URL.", { required: true, when: remote }),
    field("headers", "Request headers", references(item.headers), "One per line, for example Authorization=Bearer ${TOKEN}.", { multiline: true, when: remote }),
  ];
  return { fields, render(values) {
    const isLocal = values.type === "stdio";
    const refs = isLocal ? "env" : "headers";
    const address = isLocal ? "command" : "url";
    const destination = values[address]!.trim();
    if (!isLocal && !safeAddress(destination, values.type === "ws")) throw new Error("Enter a URL without credentials, parameters or fragments.");
    if (/\r|\n/.test(destination)) throw new Error("Use one line for the command or URL.");
    if (destination !== item[address] && (references(item[refs]).includes(MASKED_SECRET) || item.headersHelper || item.auth)) {
      throw new Error("Cannot move private authentication to a different destination.");
    }
    const updated: Record<string, unknown> = { ...item, type: values.type, [address]: destination };
    if (isLocal && values.args !== args.join("\n")) updated.args = values.args ? values.args.split(/\r?\n/) : [];
    if (values[refs] !== references(item[refs])) updated[refs] = readReferences(values[refs] ?? "", item[refs]);
    const next = json.setPath(text, ["mcpServers", id], updated);
    mcpForm(input, file, next);
    return next;
  } };
}
