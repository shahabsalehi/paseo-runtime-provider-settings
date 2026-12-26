import { TomlDocument } from "@decimalturn/toml-patch";
import type { JsonPathSegment } from "../../shared/contracts";
import type { CodecParseResult, FormatCodec } from "./types";

type TomlValues = Record<string, unknown>;
type TomlContainer = TomlValues | unknown[];

function viewValue(value: unknown, validation: boolean): unknown {
  if (typeof value === "bigint") return validation ? Number(value) : String(value);
  if (typeof value === "number" && !Number.isFinite(value)) return String(value);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((child) => viewValue(child, validation));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, viewValue(child, validation)]));
  }
  return value;
}

function hasBigInt(value: unknown): boolean {
  if (typeof value === "bigint") return true;
  return !!value && typeof value === "object" && Object.values(value).some(hasBigInt);
}

function editValue(value: unknown, previous: unknown): unknown {
  if (typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value)) {
    throw new Error("Unsafe integer: enter an exact decimal string instead.");
  }
  if (typeof previous === "bigint" && typeof value === "string" && /^[+-]?\d+$/.test(value)) {
    return BigInt(value);
  }
  if (Array.isArray(value)) return value.map((child, i) => editValue(child, Array.isArray(previous) ? previous[i] : undefined));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [
      key, editValue(child, previous && typeof previous === "object" ? Reflect.get(previous, key) : undefined),
    ]));
  }
  return value;
}

function parentOf(root: TomlValues, path: readonly JsonPathSegment[], create: boolean): TomlContainer | undefined {
  let parent: TomlContainer = root;
  for (let i = 0; i < path.length - 1; i++) {
    const key = String(path[i]);
    const value: unknown = Object.hasOwn(parent, key) ? Reflect.get(parent, key) : undefined;
    if (value && typeof value === "object" && !(value instanceof Date)) {
      parent = value as TomlContainer;
    } else if (create) {
      const next: TomlContainer = typeof path[i + 1] === "number" ? [] : {};
      Object.defineProperty(parent, key, { value: next, enumerable: true, writable: true, configurable: true });
      parent = next;
    } else return undefined;
  }
  return parent;
}

export class TomlCodec implements FormatCodec {
  readonly format = "toml" as const;

  parse(text: string): CodecParseResult {
    try {
      const doc = new TomlDocument(text, { integersAsBigInt: "asNeeded" });
      const data: TomlValues = doc.toJsObject;
      const result: CodecParseResult = { data: viewValue(data, false) as TomlValues, errors: [] };
      if (hasBigInt(data)) result.validationData = viewValue(data, true) as TomlValues;
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to read TOML.";
      const position = /(?:line\s+|\()(\d+)(?:,\s*column\s+|:)(\d+)/i.exec(message);
      return { data: {}, errors: [{ message: "Invalid TOML syntax.", line: Number(position?.[1] ?? 1), column: Number(position?.[2] ?? 1) }] };
    }
  }

  createInitialDocument() { return ""; }

  setPath(text: string, path: readonly JsonPathSegment[], value: unknown): string {
    let doc: TomlDocument;
    let data: TomlValues;
    try {
      doc = new TomlDocument(text, { integersAsBigInt: "asNeeded" });
      data = doc.toJsObject;
    } catch {
      throw new Error("Invalid TOML syntax.");
    }
    const parent = parentOf(data, path, true)!;
    const key = String(path.at(-1));
    const next = editValue(value, Object.hasOwn(parent, key) ? Reflect.get(parent, key) : undefined);
    Object.defineProperty(parent, key, { value: next, enumerable: true, writable: true, configurable: true });
    try {
      doc.patch(data);
      return doc.toTomlString;
    } catch {
      throw new Error("Unable to edit TOML.");
    }
  }

  deletePath(text: string, path: readonly JsonPathSegment[]): string {
    let doc: TomlDocument;
    let data: TomlValues;
    try {
      doc = new TomlDocument(text, { integersAsBigInt: "asNeeded" });
      data = doc.toJsObject;
    } catch {
      throw new Error("Invalid TOML syntax.");
    }
    const parent = parentOf(data, path, false);
    const key = path.at(-1)!;
    if (!parent || !Object.hasOwn(parent, key)) return text;
    if (Array.isArray(parent) && typeof key === "number") parent.splice(key, 1);
    else Reflect.deleteProperty(parent, key);
    try {
      doc.patch(data);
      return doc.toTomlString;
    } catch {
      throw new Error("Unable to edit TOML.");
    }
  }
}
