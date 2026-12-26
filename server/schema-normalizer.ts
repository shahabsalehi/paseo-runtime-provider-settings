import type {
  CustomWidgetKind,
  UiFieldKind,
  UiSchemaNode,
  UiSchemaVariant,
} from "../shared/contracts";

type RawJsonSchema = Record<string, unknown>;

const SECRET_FIELD_NAME = /^(api[_-]?key|secret|token|password|client[_-]?secret|authorization)$/i;

function humanizeKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
    .replace(/\bMcp\b/g, "MCP")
    .replace(/\bLsp\b/g, "LSP")
    .replace(/\bUrl\b/g, "URL")
    .replace(/\bId\b/g, "ID")
    .replace(/\bTui\b/g, "TUI")
    .replace(/\bCli\b/g, "CLI")
    .replace(/\bTls\b/g, "TLS")
    .replace(/\bOauth\b/g, "OAuth");
}

function classifySection(providerId: string, targetId: string, key: string, deprecated: boolean): string {
  if (deprecated) {
    return "Legacy (V1 Compatibility)";
  }
  if (providerId === "opencode" && targetId === "runtime") {
    if (["model", "default_agent", "compaction", "warming", "automations"].includes(key)) {
      return "Models & Execution";
    }
    if (["permissions", "policies", "identities"].includes(key)) {
      return "Permissions & Security";
    }
    if (key === "mcp") {
      return "MCP Servers";
    }
    if (key === "providers") {
      return "Providers";
    }
    if (key === "plugins") {
      return "Plugins";
    }
    if (key === "agents") {
      return "Agents";
    }
    if (["commands", "skills", "instructions", "references"].includes(key)) {
      return "Commands, Skills & Context";
    }
    if (["shell", "lsp", "formatter", "snapshots", "watcher", "worktree", "tool_output", "media", "websearch"].includes(key)) {
      return "Workspace & Tools";
    }
    return "System & Experimental";
  }
  if (providerId === "opencode" && targetId === "cli") {
    if (["theme", "animations", "highlights", "diffs", "mini", "cursor"].includes(key)) {
      return "Appearance & Diffs";
    }
    if (["keybinds", "leader", "mouse", "scroll", "prompt"].includes(key)) {
      return "Input & Keybinds";
    }
    if (["session", "tabs", "attention", "terminal"].includes(key)) {
      return "Session & Tabs";
    }
    return "Plugins & Debug";
  }
  if (providerId === "claude") {
    if (/model|thinking|effort|fastMode|autoCompact|advisor|fallback|teammate|agent/i.test(key)) {
      return "Models & Execution";
    }
    if (/permission|sandbox|policy|login|auth|credential|apiKey|ssh|managed|strict|skipDangerous|allowManaged|disable.*External|cowork/i.test(key)) {
      return "Permissions & Security";
    }
    if (/mcp/i.test(key)) {
      return "MCP Servers";
    }
    if (/plugin|marketplace|skill|hook|claudeMd|memory|plans|workflow|attribution|git/i.test(key)) {
      return "Plugins, Hooks & Context";
    }
    if (/theme|tui|spinner|statusLine|terminal|editor|vim|diff|syntax|voice|notif|screenReader|scroll|motion|viewMode|emoji|language|outputStyle|verbose|show/i.test(key)) {
      return "Appearance & UI";
    }
    if (/shell|worktree|env|ide|browser|file|respectGitignore|defaultShell|processWrapper/i.test(key)) {
      return "Workspace & Tools";
    }
    return "System & Experimental";
  }
  if (providerId === "codex") {
    if (/model|reasoning|compact|review|verbosity|personality|plan_mode|profile|agent|orchestrator|service_tier|responses/i.test(key)) {
      return "Models & Execution";
    }
    if (/approval|permission|sandbox|auth|login|forced_chatgpt|policy/i.test(key)) {
      return "Permissions & Security";
    }
    if (/mcp/i.test(key)) {
      return "MCP Servers";
    }
    if (/plugin|marketplace|skill|hook|instructions|memor|project_doc|apps/i.test(key)) {
      return "Plugins, Hooks & Context";
    }
    if (/tui|audio|notify|notice|hide_agent|show_raw|paste|desktop|file_opener/i.test(key)) {
      return "Appearance & UI";
    }
    if (/shell|tool|project|web_search|browser|computer_use|code_mode|ghost_snapshot|windows/i.test(key)) {
      return "Workspace & Tools";
    }
    return "System & Experimental";
  }
  if (providerId === "gemini") {
    if (["model", "modelConfigs", "agents"].includes(key)) {
      return "Models & Execution";
    }
    if (["security", "privacy", "admin", "policyPaths", "adminPolicyPaths"].includes(key)) {
      return "Permissions & Security";
    }
    if (["mcp", "mcpServers"].includes(key)) {
      return "MCP Servers";
    }
    if (["extensions", "skills", "hooks", "hooksConfig", "context", "contextManagement"].includes(key)) {
      return "Plugins, Hooks & Context";
    }
    if (["ui", "output"].includes(key)) {
      return "Appearance & UI";
    }
    if (["tools", "ide", "general", "useWriteTodos"].includes(key)) {
      return "Workspace & Tools";
    }
    return "System & Experimental";
  }
  return "General";
}

const SECTION_ORDER: Record<string, number> = {
  "Models & Execution": 1,
  Providers: 2,
  Agents: 3,
  "Permissions & Security": 4,
  "MCP Servers": 5,
  "Commands, Skills & Context": 6,
  "Plugins, Hooks & Context": 6,
  Plugins: 7,
  "Workspace & Tools": 8,
  "Appearance & UI": 9,
  "System & Experimental": 10,
  "Appearance & Diffs": 10,
  "Input & Keybinds": 11,
  "Session & Tabs": 12,
  "Plugins & Debug": 13,
  General: 20,
  "Legacy (V1 Compatibility)": 99,
};

function detectCustomWidget(
  providerId: string,
  targetId: string,
  path: readonly string[],
): CustomWidgetKind | null {
  const joined = path.join(".");
  const last = path[path.length - 1] ?? "";

  if (providerId === "opencode" && path.length === 1 && last === "plugins") {
    return "plugin_directives";
  }
  if (providerId === "opencode" && targetId === "runtime") {
    if (joined === "default_agent") return "default_agent";
    if (joined === "model" || (path[0] === "agents" && path.length === 3 && last === "model")) {
      return "model";
    }
    if (joined === "permissions" || (path[0] === "agents" && path.length === 3 && last === "permissions")) {
      return "permissions_v2";
    }
    if (joined === "permission") {
      return "permission_v1";
    }
    if (joined === "mcp") {
      return "mcp_servers";
    }
    if (joined === "providers") {
      return "providers_map";
    }
    if (joined === "agents") {
      return "agents_map";
    }
  }

  if (SECRET_FIELD_NAME.test(last)) {
    return "secret";
  }

  return null;
}

function resolveRef(rootSchema: RawJsonSchema, ref: string): RawJsonSchema {
  if (!ref.startsWith("#/")) {
    // External ref (e.g. https://models.dev/model-schema.json#/$defs/Model) -> string fallback
    return { type: "string" };
  }
  const parts = ref
    .slice(2)
    .split("/")
    .map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
  let cursor: unknown = rootSchema;
  for (const part of parts) {
    if (!cursor || typeof cursor !== "object" || !(part in (cursor as Record<string, unknown>))) {
      return { type: "string" };
    }
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor && typeof cursor === "object" && !Array.isArray(cursor)
    ? (cursor as RawJsonSchema)
    : { type: "string" };
}

function derefShallow(
  rootSchema: RawJsonSchema,
  node: RawJsonSchema,
  seenRefs: Set<string>,
): RawJsonSchema {
  if (typeof node.$ref === "string") {
    const ref = node.$ref;
    if (seenRefs.has(ref)) {
      return { type: "object" };
    }
    const nextSeen = new Set(seenRefs);
    nextSeen.add(ref);
    const target = derefShallow(rootSchema, resolveRef(rootSchema, ref), nextSeen);
    const merged: RawJsonSchema = { ...target, ...node };
    delete merged.$ref;
    if (!merged.description && target.description) {
      merged.description = target.description;
    }
    return merged;
  }
  return node;
}

function describeVariant(node: UiSchemaNode, index: number): string {
  if (node.enumValues && node.enumValues.length === 1) {
    return JSON.stringify(node.enumValues[0]);
  }
  switch (node.kind) {
    case "boolean":
      return "Boolean (true / false)";
    case "string":
      return "Text value";
    case "number":
    case "integer":
      return "Number";
    case "enum":
      return `Choice (${node.enumValues?.slice(0, 3).join(" | ") ?? "options"})`;
    case "string_array":
      return "List of strings";
    case "object":
      return node.properties && node.properties.length > 0
        ? `Structured object (${node.properties.slice(0, 3).map((p) => p.key).join(", ")}${node.properties.length > 3 ? ", ..." : ""})`
        : "Object";
    case "record":
      return "Key-value map";
    default:
      return `Option ${index + 1}`;
  }
}

export function normalizeSchemaToUiNodes(input: {
  providerId: string;
  targetId: string;
  rawSchema: RawJsonSchema;
}): UiSchemaNode[] {
  const { providerId, targetId, rawSchema } = input;
  const MAX_DEPTH = 6;

  function buildNode(
    key: string,
    rawNodeInput: RawJsonSchema,
    path: string[],
    required: boolean,
    section: string,
    seenRefs: Set<string>,
    depth: number,
  ): UiSchemaNode {
    const rawNode = derefShallow(rawSchema, rawNodeInput, seenRefs);
    const title = typeof rawNode.title === "string" && rawNode.title.trim().length > 0
      ? rawNode.title
      : humanizeKey(key);
    const description = typeof rawNode.description === "string" ? rawNode.description : "";
    const deprecated = Boolean(rawNode.deprecated) || description.trim().startsWith("@deprecated");
    const widget = detectCustomWidget(providerId, targetId, path);
    const defaultValue = rawNode.default;

    if (depth >= MAX_DEPTH) {
      return {
        key,
        title,
        description,
        section,
        kind: "json",
        widget,
        deprecated,
        required,
        defaultValue,
      };
    }

    const literalValues = Array.isArray(rawNode.enum) ? rawNode.enum
      : rawNode.const === undefined ? [] : [rawNode.const];
    const nonNull = literalValues.filter((value) => value !== null);
    if (nonNull.length > 0 && nonNull.every(
      (value): value is string | number | boolean =>
        typeof value === "string" || typeof value === "number" || typeof value === "boolean",
    )) {
      return {
        key, title, description, section, kind: "enum", widget, deprecated, required,
        defaultValue,
        enumValues: nonNull,
      };
    }

    // Handle anyOf / oneOf unions
    const unionRaw = Array.isArray(rawNode.anyOf)
      ? rawNode.anyOf
      : Array.isArray(rawNode.oneOf)
        ? rawNode.oneOf
        : null;

    if (unionRaw && unionRaw.length > 0) {
      const nonNullBranches = unionRaw.filter((branch): branch is RawJsonSchema => {
        if (!branch || typeof branch !== "object") return false;
        const b = branch as RawJsonSchema;
        return b.type !== "null";
      });

      if (nonNullBranches.length === 1) {
        const single = buildNode(key, nonNullBranches[0]!, path, required, section, seenRefs, depth + 1);
        return {
          ...single,
          title,
          description: description || single.description,
          widget: widget ?? single.widget,
          deprecated: deprecated || single.deprecated,
        };
      }

      const values = nonNullBranches.flatMap((branch) => {
        const resolved = derefShallow(rawSchema, branch, seenRefs);
        return Array.isArray(resolved.enum) ? resolved.enum : [resolved.const];
      });
      if (values.length > 0 && values.every(
        (value): value is string | number | boolean =>
          typeof value === "string" || typeof value === "number" || typeof value === "boolean",
      )) {
        return {
          key,
          title,
          description,
          section,
          kind: "enum",
          widget,
          deprecated,
          required,
          defaultValue,
          enumValues: Array.from(new Set(values)),
        };
      }

      const variants: UiSchemaVariant[] = nonNullBranches.map((branch, idx) => {
        const childNode = buildNode(
          key,
          branch,
          path,
          false,
          section,
          seenRefs,
          depth + 1,
        );
        const branchTitle =
          typeof branch.title === "string" && branch.title.trim().length > 0
            ? branch.title
            : describeVariant(childNode, idx);
        return {
          id: `variant_${idx}`,
          label: branchTitle,
          description: childNode.description || undefined,
          node: childNode,
        };
      });

      return {
        key,
        title,
        description,
        section,
        kind: "union",
        widget,
        deprecated,
        required,
        defaultValue,
        variants,
      };
    }

    const rawType = Array.isArray(rawNode.type)
      ? rawNode.type.find((t) => t !== "null")
      : rawNode.type;

    if (rawType === "boolean") {
      return {
        key,
        title,
        description,
        section,
        kind: "boolean",
        widget,
        deprecated,
        required,
        defaultValue,
      };
    }

    if (rawType === "string") {
      return {
        key,
        title,
        description,
        section,
        kind: "string",
        widget,
        deprecated,
        required,
        defaultValue,
        pattern: typeof rawNode.pattern === "string" ? rawNode.pattern : undefined,
        placeholder: typeof rawNode.default === "string" ? rawNode.default : undefined,
      };
    }

    if (rawType === "integer" || rawType === "number") {
      const kind: UiFieldKind = rawType === "integer" ? "integer" : "number";
      const min =
        typeof rawNode.minimum === "number"
          ? rawNode.minimum
          : typeof rawNode.exclusiveMinimum === "number"
            ? rawNode.exclusiveMinimum + (kind === "integer" ? 1 : 0)
            : undefined;
      const max = typeof rawNode.maximum === "number" ? rawNode.maximum : undefined;
      return {
        key,
        title,
        description,
        section,
        kind,
        widget,
        deprecated,
        required,
        defaultValue,
        minimum: min,
        maximum: max,
      };
    }

    if (rawType === "array") {
      const itemsRaw =
        rawNode.items && typeof rawNode.items === "object" && !Array.isArray(rawNode.items)
          ? derefShallow(rawSchema, rawNode.items as RawJsonSchema, seenRefs)
          : null;
      const valueSchema = itemsRaw
        ? buildNode("item", itemsRaw, [...path, "*"], false, section, seenRefs, depth + 1)
        : undefined;
      const isStringArray = valueSchema?.kind === "string" ||
        valueSchema?.enumValues?.every((value) => typeof value === "string") ||
        (!itemsRaw && Array.isArray(defaultValue) && defaultValue.length > 0 && defaultValue.every((item) => typeof item === "string"));
      return {
        key, title, description, section,
        kind: isStringArray ? "string_array" : "json",
        widget, deprecated, required, defaultValue,
        valueSchema: valueSchema?.kind === "string" ? undefined : valueSchema,
      };
    }

    if (rawType === "object" || rawNode.properties || rawNode.additionalProperties) {
      const propsObj =
        rawNode.properties && typeof rawNode.properties === "object" && !Array.isArray(rawNode.properties)
          ? (rawNode.properties as Record<string, RawJsonSchema>)
          : {};
      const reqSet = new Set(Array.isArray(rawNode.required) ? (rawNode.required as string[]) : []);
      const propEntries = Object.entries(propsObj).filter(([propKey]) => propKey !== "$schema");

      const addl = rawNode.additionalProperties;
      const hasTypedRecord = addl && typeof addl === "object" && !Array.isArray(addl);

      if (propEntries.length === 0 && (hasTypedRecord || addl === true)) {
        const valueSchema = hasTypedRecord
          ? buildNode(
              "entry",
              addl as RawJsonSchema,
              [...path, "*"],
              false,
              section,
              seenRefs,
              depth + 1,
            )
          : {
              key: "entry",
              title: "Value",
              description: "",
              section,
              kind: "string" as const,
              widget: SECRET_FIELD_NAME.test(key) ? ("secret" as const) : null,
              deprecated: false,
              required: false,
            };

        return {
          key,
          title,
          description,
          section,
          kind: "record",
          widget,
          deprecated,
          required,
          defaultValue,
          valueSchema,
        };
      }

      const childNodes = propEntries.map(([propKey, propRaw]) =>
        buildNode(
          propKey,
          propRaw,
          [...path, propKey],
          reqSet.has(propKey),
          section,
          seenRefs,
          depth + 1,
        ),
      );

      return {
        key,
        title,
        description,
        section,
        kind: "object",
        widget,
        deprecated,
        required,
        defaultValue,
        properties: childNodes,
        additionalProperties: Boolean(addl),
        valueSchema: hasTypedRecord
          ? buildNode(
              "entry",
              addl as RawJsonSchema,
              [...path, "*"],
              false,
              section,
              seenRefs,
              depth + 1,
            )
          : undefined,
      };
    }

    return {
      key,
      title,
      description,
      section,
      kind: "json",
      widget,
      deprecated,
      required,
      defaultValue,
    };
  }

  const rootProps =
    rawSchema.properties && typeof rawSchema.properties === "object" && !Array.isArray(rawSchema.properties)
      ? (rawSchema.properties as Record<string, RawJsonSchema>)
      : {};
  const rootReq = new Set(Array.isArray(rawSchema.required) ? (rawSchema.required as string[]) : []);

  const topNodes: UiSchemaNode[] = [];
  for (const [key, propSchema] of Object.entries(rootProps)) {
    if (key === "$schema") {
      continue;
    }
    const derefed = derefShallow(rawSchema, propSchema, new Set());
    const desc = typeof derefed.description === "string" ? derefed.description : "";
    const isDeprecated = Boolean(derefed.deprecated) || desc.trim().startsWith("@deprecated");
    const section = classifySection(providerId, targetId, key, isDeprecated);
    topNodes.push(buildNode(key, propSchema, [key], rootReq.has(key), section, new Set(), 0));
  }

  topNodes.sort((a, b) => {
    const orderA = SECTION_ORDER[a.section] ?? 50;
    const orderB = SECTION_ORDER[b.section] ?? 50;
    if (orderA !== orderB) {
      return orderA - orderB;
    }
    return a.key.localeCompare(b.key);
  });

  return topNodes;
}
