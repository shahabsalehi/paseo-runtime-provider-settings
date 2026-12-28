import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execCommand } from "@getpaseo/plugin/server";

type SettingNode = {
  type?: string | string[];
  description?: string;
  properties?: Record<string, SettingNode>;
  items?: SettingNode;
  enum?: (string | null)[];
  default?: unknown;
};

const settingTypes: Record<string, string> = {
  array: "array", boolean: "boolean", enum: "string", number: "number", record: "object", string: "string",
};

export async function readOmpSettingsSchema(env: NodeJS.ProcessEnv, binary = "omp"): Promise<Record<string, unknown>> {
  // Ask the installed binary for its own defaults, not the owner's files or environment overrides.
  const scratch = await mkdtemp(join(tmpdir(), "paseo-omp-schema-"));
  try {
    const isolated = {
      cwd: scratch,
      env: {
        PATH: env.PATH ?? env.Path,
        PATHEXT: env.PATHEXT,
        ComSpec: env.ComSpec,
        SystemRoot: env.SystemRoot,
        HOME: scratch,
        USERPROFILE: scratch,
        PI_CODING_AGENT_DIR: scratch,
        NO_COLOR: "1",
      },
      timeout: 5000,
    };
    const json = await execCommand(binary, ["config", "list", "--json"], isolated);
    const display = await execCommand(binary, ["config", "list"], isolated);
    const entries = JSON.parse(json.stdout) as Record<string, {
      type: string;
      description?: string;
      value?: unknown;
    }>;
    const choicesByKey = new Map<string, string[]>();
    for (const line of display.stdout.split(/\r?\n/)) {
      const match = /^\s+([\w.-]+) = .* \(([^()]+)\)$/.exec(line);
      if (match) choicesByKey.set(match[1]!, match[2]!.split("|"));
    }
    const properties: Record<string, SettingNode> = Object.create(null);
    for (const [path, meta] of Object.entries(entries)) {
      const segments = path.split(".");
      const key = segments.pop()!;
      let parent = properties;
      for (const segment of segments) {
        const child = parent[segment] ??= { type: ["object", "null"], properties: Object.create(null) };
        parent = child.properties ??= Object.create(null);
      }
      const type = settingTypes[meta.type];
      const options = meta.type === "enum" ? choicesByKey.get(path) : undefined;
      parent[key] = {
        ...parent[key],
        description: meta.description,
        ...(type ? { type: [type, "null"] } : {}),
        ...(path === "toolInterceptor.rules" ? { items: { type: "object" } } : {}),
        ...(options ? { enum: [...options, null] } : {}),
        ...(meta.value !== undefined ? { default: meta.value } : {}),
      };
    }
    if (!Object.keys(properties).length) throw new Error("Empty OMP settings registry.");
    return { type: "object", properties };
  } catch {
    throw new Error(`Could not read the OMP settings registry. Confirm the host can run \`${binary} config list --json\`.`);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
