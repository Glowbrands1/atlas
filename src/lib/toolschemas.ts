/**
 * a.56 - every tool input is parsed against the schema its own tool already
 * declares. Item E1.
 *
 * E1 was written as "zod-parse every tool input". Reading tools.ts before
 * applying the prescribed fix - s44 paid for that lesson - changed the shape
 * of the answer twice.
 *
 * 1. All 25 tools ALREADY carry a complete JSON Schema, in
 *    ATLAS_TOOLS[].input_schema. It is the schema the model is handed. A second
 *    set of zod schemas written beside them would be a second source of
 *    truth, and drift between what the model was TOLD it may send and what
 *    the server ENFORCES is exactly the gap this item exists to close. So the
 *    declared schema is enforced rather than duplicated, and a tool added
 *    tomorrow is validated the day it is added, with no second file to update
 *    and no way to forget.
 * 2. zod is not a dependency and package-lock.json is tracked, so adding one
 *    from the git bridge means hand-relaying a regenerated lockfile across a
 *    channel that corrupts about one character per 3 kB. The dependency is
 *    not worth that risk for 150 lines of validator.
 *
 * This module has no imports on purpose, so the tests can exercise it with no
 * database, no API key and no Next runtime - the reason cache.ts and csp.ts
 * were extracted in a.50.
 *
 * Where this sits relative to a.53: sanitizeToolInput is the floor - it stops
 * a crash, a prototype-pollution key, a 40 MB string. This stops a wrong
 * VALUE, which is the half that reaches the database, the calendar and the Owner's
 * PC.
 */

export interface FieldIssue {
  path: string;
  message: string;
}

export interface ParsedInput {
  ok: boolean;
  value: Record<string, unknown>;
  issues: FieldIssue[];
}

export interface JsonSchema {
  type?: string;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: readonly unknown[];
  minimum?: number;
  maximum?: number;
}

/** Matches the array cap in sanitizeToolInput, so the two cannot disagree. */
export const MAX_ARRAY_ITEMS = 1000;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function typeName(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "an array";
  const t = typeof v;
  if (t === "object") return "an object";
  if (t === "string") return "a string";
  if (t === "number") return "a number";
  if (t === "boolean") return "a boolean";
  return t;
}

function listOf(values: readonly unknown[]): string {
  return values.map((v) => String(v)).join(", ");
}

function coerce(
  v: unknown,
  schema: JsonSchema,
  path: string,
  issues: FieldIssue[]
): unknown {
  const type = schema.type;

  if (type === "string") {
    let out: string;
    if (typeof v === "string") out = v;
    else if (typeof v === "number" || typeof v === "boolean") out = String(v);
    else {
      issues.push({ path, message: "must be a string, got " + typeName(v) });
      return undefined;
    }
    if (schema.enum && schema.enum.indexOf(out) === -1) {
      issues.push({ path, message: "must be one of: " + listOf(schema.enum) });
      return undefined;
    }
    return out;
  }

  if (type === "integer" || type === "number") {
    let n: number;
    if (typeof v === "number") n = v;
    else if (typeof v === "string" && v.trim() !== "") n = Number(v);
    else n = NaN;
    if (!Number.isFinite(n)) {
      issues.push({ path, message: "must be a number, got " + typeName(v) });
      return undefined;
    }
    if (type === "integer") n = Math.trunc(n);
    // Out of range is CLAMPED, not refused. Every numeric field in the
    // catalog is a limit or a rating, where the nearest legal value is what
    // the caller meant - and refusing the whole call over one would throw
    // away the fields that were fine. Wrong TYPE is still a refusal.
    if (typeof schema.minimum === "number" && n < schema.minimum) n = schema.minimum;
    if (typeof schema.maximum === "number" && n > schema.maximum) n = schema.maximum;
    return n;
  }

  if (type === "boolean") {
    if (typeof v === "boolean") return v;
    if (v === "true") return true;
    if (v === "false") return false;
    issues.push({ path, message: "must be true or false, got " + typeName(v) });
    return undefined;
  }

  if (type === "array") {
    if (!Array.isArray(v)) {
      issues.push({ path, message: "must be an array, got " + typeName(v) });
      return undefined;
    }
    const capped = v.slice(0, MAX_ARRAY_ITEMS);
    const out: unknown[] = [];
    for (let i = 0; i < capped.length; i++) {
      const got = schema.items
        ? coerce(capped[i], schema.items, path + "[" + i + "]", issues)
        : capped[i];
      if (got !== undefined) out.push(got);
    }
    return out;
  }

  if (type === "object" || schema.properties) {
    if (!isPlainObject(v)) {
      issues.push({ path, message: "must be an object, got " + typeName(v) });
      return undefined;
    }
    return coerceObject(v, schema, path, issues);
  }

  return v;
}

function coerceObject(
  input: Record<string, unknown>,
  schema: JsonSchema,
  path: string,
  issues: FieldIssue[]
): Record<string, unknown> {
  const props = schema.properties || {};
  const out: Record<string, unknown> = {};
  const keys = Object.keys(props);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const raw = input[k];
    if (raw === undefined || raw === null) continue;
    const got = coerce(raw, props[k], path ? path + "." + k : k, issues);
    if (got !== undefined) out[k] = got;
  }

  // Undeclared keys are DROPPED rather than reported. A model that invents an
  // extra argument should not have the whole call refused over it, and every
  // key runAtlasToolDispatch actually reads is declared - that was checked tool
  // by tool when this was written, and the catalog test keeps it true.
  const required = schema.required || [];
  for (let i = 0; i < required.length; i++) {
    const k = required[i];
    const where = path ? path + "." + k : k;
    const got = out[k];
    const missing =
      got === undefined || (typeof got === "string" && got.trim() === "");
    // Do not say "is required" about a field that already has a real
    // complaint of its own; one wrong value should read as one problem.
    const alreadyBlamed = issues.some((x) => x.path === where);
    if (missing && !alreadyBlamed) issues.push({ path: where, message: "is required" });
  }
  return out;
}

/**
 * Parse one tool call's arguments against that tool's declared input_schema.
 * Returns the coerced value; on failure, every reason, so the model can fix
 * all of them in one retry instead of discovering them one at a time.
 */
export function parseToolInput(
  schema: unknown,
  input: Record<string, unknown>
): ParsedInput {
  const issues: FieldIssue[] = [];
  if (!isPlainObject(schema)) return { ok: true, value: input, issues };
  const value = coerceObject(input, schema as JsonSchema, "", issues);
  return { ok: issues.length === 0, value, issues };
}

/** What the model gets back when its arguments do not parse. */
export function invalidInputMessage(name: string, issues: FieldIssue[]): string {
  return JSON.stringify({
    error: "invalid input for " + name,
    invalid: issues.map((i) => i.path + " " + i.message),
    hint: "Correct the arguments and call " + name + " again.",
  });
}
