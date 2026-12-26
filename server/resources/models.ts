import { join } from "node:path";
import type { ResourceFile } from "../../shared/resources";
import { YamlCodec } from "../codecs/yaml";
import { inspectPath, type Discovery } from "./discovery";
import { field, type FileForm } from "./forms";
import { record, records, validId } from "./records";

const yaml = new YamlCodec();
const apis = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai", "google-vertex",
  "openai-codex-responses", "azure-openai-responses", "bedrock-converse-stream", "openrouter-decisions", "openai-decisions",
  "google-decisions", "workers-ai-systemone", "liquid-systemone", "nace-systemone", "ollama-systemone", "subq-systemone", "stencil-systemone", "typesafe"];
const limits = ["contextWindow", "maxContextWindow", "maxTokens"] as const;
const validModel = (id: string) => id.split("/").every((part) => /^[\w][\w.:+-]*$/.test(part));

function definitions(text: string) {
  const { data, errors } = yaml.parse(text);
  if (errors.length || (data.providers !== undefined && !record(data.providers))) throw new Error("Check the providers mapping in the YAML file.");
  const providers = new Map<string, { data: Record<string, unknown>; models: Map<string, number> }>();
  for (const [id, provider] of Object.entries(data.providers ?? {})) {
    if (!validId(id) || !record(provider) || (provider.models !== undefined && !Array.isArray(provider.models))) {
      throw new Error("Check provider IDs and model lists.");
    }
    const models = new Map<string, number>();
    for (const model of provider.models ?? []) {
      if (!record(model) || typeof model.id !== "string" || !validModel(model.id) || models.has(model.id)) {
        throw new Error("Each model needs a unique ID within the provider.");
      }
      models.set(model.id, models.size);
    }
    providers.set(id, { data: provider, models });
  }
  return providers;
}

export async function discoverModels(ctx: Discovery) {
  const primary = join(ctx.global, "models.yml");
  const alternate = join(ctx.global, "models.yaml");
  let path = primary;
  try {
    if (!await inspectPath(primary)) {
      if (await inspectPath(alternate)) path = alternate;
      else if (await inspectPath(join(ctx.global, "models.json"))) {
        ctx.notes.push("This profile uses legacy models.json. Manage migration in OMP before editing definitions here.");
        return;
      }
    }
  } catch {
    ctx.notes.push("Check the profile’s model files. Linked or inaccessible files cannot be edited.");
    return;
  }
  ctx.notes.push("Use provider/model in Model roles to select a definition. These edits never select a model, contact an endpoint or open stored accounts.");
  await records(ctx, path, "global", "Active OMP profile", (text) => {
    const rows = [];
    for (const [id, { data, models }] of definitions(text)) {
      const privateAuth = data.apiKey || data.headers || data.auth === "oauth";
      rows.push({ id, reason: `Provider · ${models.size} declared models${privateAuth ? " · Authentication hidden" : ""}` });
      for (const name of models.keys()) rows.push({ id: `${id}/${name}`, reason: `Model supplied by ${id}` });
    }
    return rows;
  }, ctx.workspace ? undefined : {
    label: "Definition", example: "lab or lab/assistant", validate(id) {
      const [provider, ...parts] = id.split("/");
      return validId(provider!) && (!parts.length || validModel(parts.join("/")));
    },
  });
}

function endpoint(value: unknown) {
  if (typeof value !== "string" || /\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.search && !url.hash && !url.username && !url.password;
  } catch { return false; }
}

function modelLimit(value: string) {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) throw new Error("Token limits must be positive whole numbers.");
  return Number(value);
}

export function modelForm(file: ResourceFile, text: string): FileForm {
  const [id, ...parts] = file.itemId!.split("/");
  const modelId = parts.join("/");
  const current = definitions(text).get(id!);
  const provider = current?.data ?? {};
  const index = current?.models.get(modelId);
  const models = provider.models as Record<string, unknown>[] | undefined;
  const model = index === undefined ? {} : models![index]!;
  const connection = !modelId || !current;
  const privateAuth = provider.apiKey || provider.headers || provider.auth === "oauth";
  const fields = [];
  if (connection) {
    if (provider.baseUrl !== undefined && !endpoint(provider.baseUrl)) throw new Error("Check the endpoint. Embedded credentials and query strings are not shown.");
    if (provider.api !== undefined && !apis.includes(String(provider.api))) throw new Error("Manage this provider’s custom API in OMP.");
    fields.push(field("baseUrl", "Provider URL", provider.baseUrl, privateAuth ? "Authentication is hidden. Keep its original destination." : "Base address for every model on this provider, including /v1 if required.", { required: true }),
      field("api", "Provider API", provider.api, "Choose the protocol your endpoint supports.", { options: ["", ...apis], required: !provider.type }));
    if (!privateAuth) {
      fields.push(field("auth", "Authentication", provider.auth === "none" ? "None" : "Environment variable", "For a server without a key, choose None.", { options: ["Environment variable", "None"] }),
        field("apiKey", "Environment variable name", "", "Use a name like LAB_API_KEY. Never enter the key itself.", { required: true, when: { key: "auth", values: ["Environment variable"] } }));
    }
  }
  if (modelId) {
    fields.push(field("name", "Display name", model.name, "Optional label in OMP. The model ID stays the same."),
      field("modelApi", "Model API", model.api, "Leave at Default to use the provider’s protocol.", { options: ["", ...apis, ...(typeof model.api === "string" && !apis.includes(model.api) ? [model.api] : [])] }),
      field("contextWindow", "Context window", String(model.contextWindow ?? ""), "Tokens available for the prompt and conversation."),
      field("maxContextWindow", "Extended context", String(model.maxContextWindow ?? ""), "Optional larger window for extended mode."),
      field("maxTokens", "Output limit", String(model.maxTokens ?? ""), "Maximum tokens the model can return."),
      field("reasoning", "Reasoning support", typeof model.reasoning === "boolean" ? model.reasoning ? "Yes" : "No" : "", "Choose Yes only for a reasoning model.", { options: ["", "Yes", "No"] }));
  }
  return { fields, render(values) {
    const parent = ["providers", id!];
    let next = text;
    const patch = (path: (string | number)[], key: string, old: unknown, value: unknown) => {
      if (old === value) return;
      next = value === undefined ? yaml.deletePath(next, [...path, key]) : yaml.setPath(next, [...path, key], value);
    };
    if (connection) {
      if (!endpoint(values.baseUrl)) throw new Error("Use an HTTP or HTTPS base URL without credentials or parameters.");
      if (privateAuth && values.baseUrl !== provider.baseUrl) throw new Error("Cannot move hidden credentials to a different endpoint.");
      patch(parent, "baseUrl", provider.baseUrl, values.baseUrl);
      patch(parent, "api", provider.api, values.api || undefined);
      if (!privateAuth) {
        const auth = values.auth === "None" ? "none" : "apiKey";
        if (auth === "apiKey" && !/^[A-Z_][A-Z0-9_]*$/.test(values.apiKey!)) throw new Error("Enter an uppercase environment variable name, not a credential.");
        patch(parent, "auth", provider.auth, auth);
        patch(parent, "apiKey", provider.apiKey, values.apiKey);
      }
    }
    if (modelId) {
      if (!connection && (!provider.baseUrl || (!provider.apiKey && !["none", "oauth"].includes(String(provider.auth))))) {
        throw new Error("Set the provider URL and authentication in its provider entry first.");
      }
      if (!values.modelApi && !(connection ? values.api : provider.api) && !provider.type) throw new Error("Choose a model API or set the provider default.");
      const path = [...parent, "models", index ?? current?.models.size ?? 0];
      patch(path, "id", model.id, modelId);
      patch(path, "name", model.name, values.name!.trim() || undefined);
      patch(path, "api", model.api, values.modelApi || undefined);
      for (const key of limits) patch(path, key, model[key], values[key] ? modelLimit(values[key]!) : undefined);
      if (values.maxContextWindow && Number(values.maxContextWindow) < Number(values.contextWindow)) throw new Error("Extended context cannot be smaller than the normal window.");
      patch(path, "reasoning", model.reasoning, values.reasoning ? values.reasoning === "Yes" : undefined);
    }
    definitions(next);
    return next;
  } };
}
