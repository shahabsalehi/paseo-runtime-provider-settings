import {
  applyEdits,
  createScanner,
  findNodeAtLocation,
  modify,
  parse,
  parseTree,
  SyntaxKind,
  printParseErrorCode,
  type ParseError,
} from "jsonc-parser/lib/esm/main.js";
import type { ConfigFormat, JsonPathSegment, ParseIssue } from "../../shared/contracts";
import type { CodecFormatOptions, CodecParseResult, FormatCodec } from "./types";

function offsetToLineColumn(text: string, offset: number): { line: number; column: number } {
  const clamped = Math.max(0, Math.min(offset, text.length));
  let line = 1;
  let lastLineStart = 0;
  for (let i = 0; i < clamped; i++) {
    if (text.charCodeAt(i) === 10) {
      line += 1;
      lastLineStart = i + 1;
    }
  }
  return { line, column: clamped - lastLineStart + 1 };
}

function detectEol(text: string): "\n" | "\r\n" {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class JsoncCodec implements FormatCodec {
  readonly format: ConfigFormat;
  private readonly allowTrailingComma: boolean;

  constructor(format: "jsonc" | "json" = "jsonc", allowTrailingComma = format === "jsonc") {
    this.format = format;
    this.allowTrailingComma = allowTrailingComma;
  }

  parse(text: string): CodecParseResult {
    const trimmed = text.trim();
    if (trimmed.length === 0) {
      return this.format === "json"
        ? { data: {}, errors: [{ message: "JSON parse error (ValueExpected)", line: 1, column: 1 }] }
        : { data: {}, errors: [] };
    }

    const rawErrors: ParseError[] = [];
    const parsed = parse(text, rawErrors, {
      allowTrailingComma: this.allowTrailingComma,
      disallowComments: this.format === "json",
      allowEmptyContent: true,
    });

    const errors: ParseIssue[] = rawErrors.map((err) => {
      const pos = offsetToLineColumn(text, err.offset);
      return {
        message: `JSON parse error (${printParseErrorCode(err.error)})`,
        line: pos.line,
        column: pos.column,
      };
    });

    if (!isPlainObject(parsed)) {
      if (errors.length === 0) {
        errors.push({
          message: "Root configuration value must be a JSON object",
          line: 1,
          column: 1,
        });
      }
      return { data: {}, errors };
    }

    return { data: parsed, errors };
  }

  createInitialDocument(schemaUrl?: string | null): string {
    if (schemaUrl) {
      return `{\n  "$schema": ${JSON.stringify(schemaUrl)}\n}\n`;
    }
    return "{\n}\n";
  }

  setPath(
    existingText: string,
    path: readonly JsonPathSegment[],
    value: unknown,
    options?: CodecFormatOptions & { schemaUrl?: string | null },
  ): string {
    const baseText =
      existingText.trim().length === 0
        ? this.createInitialDocument(options?.schemaUrl)
        : existingText;

    const eol = options?.eol ?? detectEol(baseText);
    const formattingOptions = {
      tabSize: options?.tabSize ?? 2,
      insertSpaces: options?.insertSpaces ?? true,
      eol,
    };

    const edits = modify(baseText, [...path], value, { formattingOptions });
    const next = applyEdits(baseText, edits);
    return next.endsWith("\n") ? next : `${next}${eol}`;
  }

  deletePath(
    existingText: string,
    path: readonly JsonPathSegment[],
    options?: CodecFormatOptions,
  ): string {
    if (existingText.trim().length === 0) {
      return existingText;
    }
    const root = parseTree(existingText, [], { allowTrailingComma: this.allowTrailingComma });
    const node = root && findNodeAtLocation(root, [...path]);
    if (!node) return existingText;
    const target = node.parent?.type === "property" ? node.parent : node;
    const parent = target.parent;
    if (!parent?.children) return existingText;
    const index = parent.children.indexOf(target);
    if (index < 0) return existingText;

    // Remove only the node and one separator, leaving all surrounding comments intact.
    const start = index > 0 ? parent.children[index - 1]!.offset + parent.children[index - 1]!.length : target.offset + target.length;
    const end = index > 0 ? target.offset : (parent.children[1]?.offset ?? parent.offset + parent.length - 1);
    const scanner = createScanner(existingText);
    scanner.setPosition(start);
    let comma = -1;
    while (scanner.getPosition() < end) {
      const token = scanner.scan();
      if (token === SyntaxKind.CommaToken) { comma = scanner.getTokenOffset(); break; }
      if (token === SyntaxKind.EOF) break;
    }
    const edits = [{ offset: target.offset, length: target.length, content: "" }];
    if (comma >= 0) edits.push({ offset: comma, length: 1, content: "" });
    return applyEdits(existingText, edits);
  }
}
