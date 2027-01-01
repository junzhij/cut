/** Checks tool arguments against the JSON Schema subset Cut's MCP tool definitions use. */

type Schema = Record<string, unknown>;

export type ToolArgsCheck =
  | { ok: true; args: Record<string, unknown> }
  | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(
        row[j]! + 1,
        next[j - 1]! + 1,
        row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    row = next;
  }
  return row[b.length]!;
}

function didYouMean(given: string, options: readonly string[]): string {
  const lower = given.toLowerCase();
  const best = options
    .map((option) => ({ option, distance: editDistance(lower, option.toLowerCase()) }))
    .sort((a, b) => a.distance - b.distance)[0];
  return best && best.distance <= Math.max(2, Math.floor(given.length / 3))
    ? ` Did you mean "${best.option}"?`
    : "";
}

function typesOf(schema: Schema): string[] {
  if (typeof schema.type === "string") return [schema.type];
  return Array.isArray(schema.type) ? schema.type.filter((t): t is string => typeof t === "string") : [];
}

function matchesType(value: unknown, type: string): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return isRecord(value);
    case "null":
      return value === null;
    default:
      return true;
  }
}

function describe(value: unknown): string {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

function checkValue(schema: Schema, value: unknown, path: string): string | null {
  const types = typesOf(schema);
  if (types.length > 0 && !types.some((t) => matchesType(value, t))) {
    return `${path} must be ${types.join(" or ")}, got ${describe(value)}.`;
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    const options = schema.enum.filter((o): o is string => typeof o === "string");
    const hint = typeof value === "string" ? didYouMean(value, options) : "";
    return `${path} must be one of ${schema.enum.map((o) => JSON.stringify(o)).join(", ")}, got ${describe(value)}.${hint}`;
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      return `${path} must be at least ${schema.minimum}, got ${value}.`;
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      return `${path} must be at most ${schema.maximum}, got ${value}.`;
    }
  }
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      return `${path} must not be empty.`;
    }
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
      return `${path} must be at most ${schema.maxLength} characters, got ${value.length}.`;
    }
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      return `${path} needs at least ${schema.minItems} item(s).`;
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      return `${path} takes at most ${schema.maxItems} items per call, got ${value.length}. Split it into several calls.`;
    }
    if (isRecord(schema.items)) {
      for (let i = 0; i < value.length; i++) {
        const error = checkValue(schema.items, value[i], `${path}[${i}]`);
        if (error) return error;
      }
    }
    return null;
  }
  return isRecord(value) ? checkObject(schema, value, path) : null;
}

function checkObject(schema: Schema, value: Record<string, unknown>, path: string): string | null {
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const known = Object.keys(properties);
  const label = (key: string) => (path ? `${path}.${key}` : `"${key}"`);

  for (const key of Object.keys(value)) {
    const property = properties[key];
    if (isRecord(property)) {
      const error = checkValue(property, value[key], label(key));
      if (error) return error;
    } else if (schema.additionalProperties === false) {
      return `Unknown parameter ${label(key)}.${didYouMean(key, known)} Allowed: ${known.join(", ") || "none"}.`;
    } else if (isRecord(schema.additionalProperties)) {
      const error = checkValue(schema.additionalProperties, value[key], label(key));
      if (error) return error;
    }
  }
  for (const key of Array.isArray(schema.required) ? schema.required : []) {
    if (typeof key === "string" && value[key] === undefined) {
      return `Missing required parameter ${label(key)}.`;
    }
  }
  return null;
}

/** Models often send null for a parameter they mean to leave out. */
function dropNullOptionals(schema: Schema, args: Record<string, unknown>): Record<string, unknown> {
  const properties = isRecord(schema.properties) ? schema.properties : {};
  return Object.fromEntries(
    Object.entries(args).filter(([key, value]) => {
      const property = properties[key];
      return value !== null || !isRecord(property) || typesOf(property).includes("null");
    }),
  );
}

/**
 * Rejects misspelled parameters, wrong types and out-of-range values with a message the agent can act on,
 * so a mistake never passes for an empty or default result.
 */
export function checkToolArgs(
  definition: { inputSchema: Record<string, unknown> },
  args: Record<string, unknown>,
): ToolArgsCheck {
  const clean = dropNullOptionals(definition.inputSchema, args);
  const error = checkObject(definition.inputSchema, clean, "");
  return error ? { ok: false, error } : { ok: true, args: clean };
}
