import { encodePathKey, MASKED_SECRET, type JsonPathSegment, type ProvenanceEntry, type ScopeKind } from "../shared/contracts";
import type { ConfigMergeRule } from "./drivers/types";

export interface ScopedLayer {
  scope: ScopeKind;
  label?: string;
  values: Record<string, unknown>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepClone<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => deepClone(item)) as unknown as T;
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = deepClone(v);
    }
    return out as unknown as T;
  }
  return value;
}

const SECRET_KEY_PATTERN = /api[_-]?key|secret|token|password|authorization/i;
const NON_SECRET_KEY_PATTERN =
  /(?:^|[_-])(url|uri|issuer|helper|file|path|dir|mode|scope|scopes|port|method|substitution|field|limit|budget|count|window|ttl|ms|seconds|timeout|env[_-]?var)$|(?:Url|Uri|Issuer|Helper|File|Path|Dir|Mode|Scope|Scopes|Port|Method|Field|Limit|Budget|Count|Window|Ttl|Ms|Seconds|Timeout|EnvVar)$|skip[_-].*[_-]auth$|(?:max|min|output|thinking|context|retained|threshold|recent|keep)[_-]?(?:[a-z]+[_-])?tokens?(?:[_-]?(?:limit|budget|field|count|scope))?$/i;
const SAFE_SUBSTITUTION_PATTERN = /^\{(env|file):[^}]+\}$/;

function isSecretPathAndRawValue(path: readonly JsonPathSegment[], value: unknown): value is string {
  if (typeof value !== "string" || value.trim().length === 0 || SAFE_SUBSTITUTION_PATTERN.test(value.trim())) {
    return false;
  }
  let keyIndex = path.length - 1;
  while (typeof path[keyIndex] === "number") keyIndex -= 1;
  const key = String(path[keyIndex] ?? "");
  const parent = path[keyIndex - 1];
  if (parent === "env_http_headers") return false;
  if (parent === "headers" || parent === "http_headers") {
    return true;
  }
  if (NON_SECRET_KEY_PATTERN.test(key)) {
    return false;
  }
  return SECRET_KEY_PATTERN.test(key) ||
    ((parent === "environment" || parent === "env") && /key|auth/i.test(key));
}

function mapConfigStrings(
  value: unknown,
  path: JsonPathSegment[],
  map: (text: string, path: readonly JsonPathSegment[]) => string,
  inPlace: boolean,
): unknown {
  if (typeof value === "string") return map(value, path);
  const array = Array.isArray(value);
  if (!array && !isPlainObject(value)) return value;

  let result = value;
  for (const [key, child] of Object.entries(value)) {
    path.push(array ? Number(key) : key);
    const next = mapConfigStrings(child, path, map, inPlace);
    path.pop();
    if (next !== child) {
      if (!inPlace && result === value) {
        result = array ? value.slice() : { ...value };
      }
      (result as Record<string, unknown>)[key] = next;
    }
  }
  return result;
}

export function redactConfigSecrets(values: Record<string, unknown>): void {
  mapConfigStrings(values, [], (text, path) => isSecretPathAndRawValue(path, text) ? MASKED_SECRET : text, true);
}

export function readOwnConfigPath(value: unknown, path: readonly JsonPathSegment[]): unknown {
  for (const segment of path) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, segment)) return undefined;
    value = (value as Record<string, unknown>)[segment];
  }
  return value;
}

export function restoreMaskedSecrets(
  value: unknown,
  document: Record<string, unknown>,
  editPath: readonly JsonPathSegment[],
  formatLabel = "JSONC",
): unknown {
  return mapConfigStrings(value, [...editPath], (text, path) => {
    if (text !== MASKED_SECRET) return text;

    // Indices in a replacement array do not identify the original items.
    if (path.some((segment, i) => i >= editPath.length && typeof segment === "number")) {
      throw new Error(`Edit this array in Raw ${formatLabel} to keep its masked secrets.`);
    }
    const previous = readOwnConfigPath(document, path);
    if (!isSecretPathAndRawValue(path, previous)) {
      throw new Error(`Masked secrets can only be kept in their original file and field. Enter a replacement or use Raw ${formatLabel}.`);
    }
    return previous;
  }, false);
}

/**
 * Merges layers in ascending precedence order (e.g. `global` -> `workspace` -> `managed`),
 * returning the effective merged config, per-path provenance map, and detected raw-secret map.
 */
export function mergeScopedLayers(
  layers: readonly ScopedLayer[],
  concatenatedRootArrays?: readonly string[],
  mergeRule?: ConfigMergeRule,
): {
  effectiveConfig: Record<string, unknown>;
  provenance: Record<string, ProvenanceEntry>;
  secretMaskMap: Record<string, boolean>;
} {
  const effectiveConfig: Record<string, unknown> = {};
  const provenance: Record<string, ProvenanceEntry> = {};
  const secretMaskMap: Record<string, boolean> = {};

  function applyObject(
    target: Record<string, unknown>,
    source: Record<string, unknown>,
    layer: ScopedLayer,
    prefix: JsonPathSegment[],
  ): void {
    const { scope, label } = layer;
    for (const [key, rawVal] of Object.entries(source)) {
      if (key === "$schema" || key === "__proto__") {
        continue;
      }
      const currentPath = [...prefix, key];
      const mode = mergeRule?.(currentPath, scope, rawVal);
      if (mode === "inherit") continue;
      const pathKey = encodePathKey(currentPath);
      const prevProvenance = Object.hasOwn(provenance, pathKey) ? provenance[pathKey] : undefined;
      const existingVal = Object.hasOwn(target, key) ? target[key] : undefined;

      if (isPlainObject(rawVal) && isPlainObject(existingVal) && mode !== "replace") {
        provenance[pathKey] = {
          sourceScope: scope,
          sourceLabel: label,
          overriddenScopes: prevProvenance
            ? Array.from(new Set([...prevProvenance.overriddenScopes, prevProvenance.sourceScope]))
            : [],
          inheritedValue: prevProvenance ? deepClone(existingVal) : undefined,
          inheritedFrom: prevProvenance ? prevProvenance.sourceScope : null,
          lockedByManaged: scope === "managed" || Boolean(prevProvenance?.lockedByManaged),
        };
        applyObject(existingVal, rawVal, layer, currentPath);
      } else if (isPlainObject(rawVal)) {
        if (mode === "replace" && isPlainObject(existingVal)) {
          const descendants = `${pathKey}/`;
          for (const key of Object.keys(provenance)) {
            if (key.startsWith(descendants)) delete provenance[key];
          }
        }
        const freshObj: Record<string, unknown> = {};
        target[key] = freshObj;
        provenance[pathKey] = {
          sourceScope: scope,
          sourceLabel: label,
          overriddenScopes: prevProvenance
            ? Array.from(new Set([...prevProvenance.overriddenScopes, prevProvenance.sourceScope]))
            : [],
          inheritedValue: prevProvenance ? deepClone(existingVal) : undefined,
          inheritedFrom: prevProvenance ? prevProvenance.sourceScope : null,
          lockedByManaged: scope === "managed" || Boolean(prevProvenance?.lockedByManaged),
        };
        applyObject(freshObj, rawVal, layer, currentPath);
      } else {
        const previousSnapshot = prevProvenance ? deepClone(existingVal) : undefined;
        const next = deepClone(rawVal);
        const concatenates = prefix.length === 0 && concatenatedRootArrays?.includes(key);
        let sourceLabel = label;
        const workspaceMode = Array.isArray(next) ? mergeRule?.(currentPath, "workspace", next) : undefined;
        if (Array.isArray(existingVal) && Array.isArray(next)) {
          if ((concatenates || mode === "append" || mode === "prepend" || mode === "union") && label && prevProvenance?.sourceLabel) {
            sourceLabel = mode === "prepend" ? `${label} → ${prevProvenance.sourceLabel}` : `${prevProvenance.sourceLabel} → ${label}`;
          }
          target[key] = mode === "prepend" ? next.concat(existingVal)
            : mode === "append" || concatenates ? existingVal.concat(next)
            : mode === "union" ? Array.from(new Set(existingVal.concat(next)))
            : next;
        } else {
          target[key] = next;
        }
        provenance[pathKey] = {
          sourceScope: scope,
          sourceLabel,
          overriddenScopes: prevProvenance
            ? Array.from(new Set([...prevProvenance.overriddenScopes, prevProvenance.sourceScope]))
            : [],
          inheritedValue: previousSnapshot,
          inheritedFrom: prevProvenance ? prevProvenance.sourceScope : null,
          lockedByManaged: !concatenates && (scope === "managed" || Boolean(prevProvenance?.lockedByManaged)),
          mergesWorkspaceList: concatenates || workspaceMode === "append" || workspaceMode === "prepend" || workspaceMode === "union" || undefined,
        };
      }
    }
  }

  for (const layer of layers) {
    applyObject(effectiveConfig, layer.values, layer, []);
  }

  mapConfigStrings(effectiveConfig, [], (text, path) => {
    if (text === MASKED_SECRET && isSecretPathAndRawValue(path, text)) {
      secretMaskMap[encodePathKey(path)] = true;
    }
    return text;
  }, true);
  return { effectiveConfig, provenance, secretMaskMap };
}
