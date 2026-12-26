import { isMap, LineCounter, parseDocument, type Document } from "yaml";
import type { JsonPathSegment } from "../../shared/contracts";
import type { CodecFormatOptions, CodecParseResult, FormatCodec } from "./types";

function assertJsonTree(value: unknown, parents = new Set<object>()): void {
  if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Expected a finite number.");
  if (value === null || typeof value !== "object") return;
  if (parents.has(value)) throw new Error("Cyclic YAML aliases cannot be edited.");
  parents.add(value);
  for (const child of Object.values(value)) assertJsonTree(child, parents);
  parents.delete(value);
}

export class YamlCodec implements FormatCodec {
  readonly format = "yaml" as const;

  parse(text: string): CodecParseResult {
    const positions = new LineCounter();
    const doc = parseDocument(text, { lineCounter: positions, stringKeys: true });
    if (doc.errors.length) {
      return { data: {}, errors: doc.errors.map(({ pos }) => {
        const { line, col } = positions.linePos(pos[0]);
        return { message: "Invalid YAML syntax.", line, column: col };
      }) };
    }
    if (!doc.contents) return { data: {}, errors: [] };
    try {
      if (!isMap(doc.contents)) throw new Error("Expected a YAML mapping at the root.");
      const data: Record<string, unknown> = doc.toJS({ maxAliasCount: 50 });
      assertJsonTree(data);
      return { data, errors: [] };
    } catch (error) {
      const message = error instanceof Error && [
        "Expected a YAML mapping at the root.",
        "Expected a finite number.",
        "Cyclic YAML aliases cannot be edited.",
      ].includes(error.message) ? error.message : "Unable to read YAML.";
      return { data: {}, errors: [{ message, line: 1, column: 1 }] };
    }
  }

  createInitialDocument(): string {
    return "{}\n";
  }

  setPath(text: string, path: readonly JsonPathSegment[], value: unknown, options?: CodecFormatOptions): string {
    try {
      const doc = parseDocument(text, { stringKeys: true });
      if (doc.errors.length) throw new Error();
      doc.setIn(path, value);
      return this.print(doc, text, options);
    } catch {
      throw new Error("Unable to edit YAML.");
    }
  }

  deletePath(text: string, path: readonly JsonPathSegment[], options?: CodecFormatOptions): string {
    try {
      const doc = parseDocument(text, { stringKeys: true });
      if (doc.errors.length) throw new Error();
      return doc.deleteIn(path) ? this.print(doc, text, options) : text;
    } catch {
      throw new Error("Unable to edit YAML.");
    }
  }

  private print(doc: Document.Parsed, previous: string, options?: CodecFormatOptions): string {
    const text = doc.toString({ lineWidth: 0, indent: options?.tabSize ?? 2 });
    return (options?.eol ?? (previous.includes("\r\n") ? "\r\n" : "\n")) === "\r\n"
      ? text.replaceAll("\n", "\r\n")
      : text;
  }
}
