import AjvImport from "ajv";
import Ajv2020Import, { type ErrorObject } from "ajv/dist/2020.js";
import type { ValidationIssue } from "../shared/contracts";

function unwrapCommonJs<T>(module: T): T {
  if (module && typeof module === "object" && "default" in module && typeof module.default === "function") {
    // Paseo's bundler can wrap the Ajv constructor one extra time.
    return module.default as T;
  }
  return module;
}

const Ajv = unwrapCommonJs(AjvImport);
const Ajv2020 = unwrapCommonJs(Ajv2020Import);

const MODELS_DEV_STUB_SCHEMA = {
  $id: "https://models.dev/model-schema.json",
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $defs: {
    Model: {
      type: "string",
    },
  },
};

type Validate = (candidate: Record<string, unknown>) => ValidationIssue[];

export class SchemaValidator {
  // A refresh replaces the schema object, even when the provider and target are unchanged.
  private readonly cache = new WeakMap<Record<string, unknown>, Validate | null>();

  compile(schema: Record<string, unknown>): Validate | null {
    const cached = this.cache.get(schema);
    if (cached !== undefined) return cached;
    try {
      const draft07 = /draft-07/i.test(String(schema.$schema ?? ""));
      const Validator = draft07 ? Ajv : Ajv2020;
      const ajv = new Validator({
        strict: false,
        allErrors: true,
        allowUnionTypes: true,
        validateFormats: false,
      });
      if (!draft07) ajv.addSchema(MODELS_DEV_STUB_SCHEMA);
      const validate = ajv.compile(schema);
      if ("$async" in validate) throw new Error("Asynchronous validation is not supported.");
      const check: Validate = (candidate) =>
        validate(candidate) || !validate.errors ? [] : this.formatErrors(validate.errors);
      this.cache.set(schema, check);
      return check;
    } catch {
      this.cache.set(schema, null);
      return null;
    }
  }

  private formatErrors(errors: ErrorObject[]): ValidationIssue[] {
    const seen = new Set<string>();
    const issues: ValidationIssue[] = [];

    for (const err of errors) {
      // Skip noisy parent anyOf/oneOf summary errors when concrete leaf errors are present
      if ((err.keyword === "anyOf" || err.keyword === "oneOf") && errors.length > 1) {
        continue;
      }
      const path = err.instancePath ? err.instancePath.replace(/^\//, "").replace(/\//g, ".") : "(root)";
      let message = err.message ?? "Invalid value";
      if (err.keyword === "additionalProperties" && typeof err.params?.additionalProperty === "string") {
        message = `Unknown property "${err.params.additionalProperty}"`;
      } else if (err.keyword === "enum" && Array.isArray(err.params?.allowedValues)) {
        message = `Must be one of: ${err.params.allowedValues.join(", ")}`;
      }
      const dedupeKey = `${path}::${message}`;
      if (!seen.has(dedupeKey)) {
        seen.add(dedupeKey);
        issues.push({ path, message });
      }
    }

    if (issues.length === 0 && errors.length > 0) {
      const first = errors[0]!;
      const path = first.instancePath ? first.instancePath.replace(/^\//, "").replace(/\//g, ".") : "(root)";
      issues.push({ path, message: first.message ?? "Value does not match any allowed schema variant" });
    }

    return issues;
  }
}
