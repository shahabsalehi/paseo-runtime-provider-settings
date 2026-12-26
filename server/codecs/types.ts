import type { ConfigFormat, JsonPathSegment, ParseIssue } from "../../shared/contracts";

export interface CodecParseResult {
  data: Record<string, unknown>;
  validationData?: Record<string, unknown>;
  errors: ParseIssue[];
}

export interface CodecFormatOptions {
  tabSize?: number;
  insertSpaces?: boolean;
  eol?: "\n" | "\r\n";
}

/**
 * Format-agnostic non-destructive document codec.
 * - `jsonc` / `json`: backed by `jsonc-parser` (preserves comments, formatting, trailing commas)
 * - `yaml`: backed by the `yaml` document AST (preserves comments)
 */
export interface FormatCodec {
  readonly format: ConfigFormat;
  parse(text: string): CodecParseResult;
  setPath(
    existingText: string,
    path: readonly JsonPathSegment[],
    value: unknown,
    options?: CodecFormatOptions & { schemaUrl?: string | null },
  ): string;
  deletePath(
    existingText: string,
    path: readonly JsonPathSegment[],
    options?: CodecFormatOptions,
  ): string;
  createInitialDocument(schemaUrl?: string | null): string;
}
