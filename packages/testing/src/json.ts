import { Predicate, Schema } from "effect";

/**
 * Converts a runtime value into JSON without throwing.
 *
 * Test doubles receive platform payloads typed as `unknown` at the SDK edge.
 * The recorder keeps those payloads as JSON, so binary attachments, dates and
 * functions are replaced with a stable, readable marker instead of failing the
 * test after the fact.
 */
export const jsonOf = (value: unknown): Schema.Json => {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "function") return "[function]";
  if (typeof value === "symbol") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Uint8Array) return `[binary:${value.byteLength}]`;
  if (value instanceof ArrayBuffer) return `[binary:${value.byteLength}]`;
  if (Array.isArray(value)) return value.map(jsonOf);
  if (Predicate.isObject(value)) {
    const out: Record<string, Schema.Json> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) continue;
      out[key] = jsonOf(entry);
    }
    return out;
  }
  return "[unserializable]";
};

/** Whether a JSON value is an object rather than an array or primitive. */
export const isJsonObject = (value: Schema.Json): value is Schema.JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value);

/**
 * Finds the first object in a JSON tree matching `predicate`.
 *
 * Depth-first and pre-order, which is the order both Discord components and
 * Slack blocks are serialized in, so the first match is the one a user sees
 * first.
 */
export const findJsonObject = (
  value: Schema.Json,
  predicate: (object: Schema.JsonObject) => boolean,
): Schema.JsonObject | undefined => {
  if (Array.isArray(value)) {
    for (const child of value) {
      const found = findJsonObject(child, predicate);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!isJsonObject(value)) return undefined;
  if (predicate(value)) return value;
  for (const child of Object.values(value)) {
    const found = findJsonObject(child, predicate);
    if (found !== undefined) return found;
  }
  return undefined;
};

/** Every object in a JSON tree matching `predicate`, in pre-order. */
export const filterJsonObjects = (
  value: Schema.Json,
  predicate: (object: Schema.JsonObject) => boolean,
): ReadonlyArray<Schema.JsonObject> => {
  const out: Array<Schema.JsonObject> = [];
  const visit = (current: Schema.Json): void => {
    if (Array.isArray(current)) {
      for (const child of current) visit(child);
      return;
    }
    if (!isJsonObject(current)) return;
    if (predicate(current)) out.push(current);
    for (const child of Object.values(current)) visit(child);
  };
  visit(value);
  return out;
};

/** Collects string values under any of `keys`, in traversal order. */
export const collectStrings = (
  value: Schema.Json,
  keys: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const keySet = new Set(keys);
  const out: Array<string> = [];
  const visit = (current: Schema.Json): void => {
    if (Array.isArray(current)) {
      for (const child of current) visit(child);
      return;
    }
    if (!isJsonObject(current)) return;
    for (const [key, child] of Object.entries(current)) {
      if (keySet.has(key) && typeof child === "string") out.push(child);
      else visit(child);
    }
  };
  visit(value);
  return out;
};
