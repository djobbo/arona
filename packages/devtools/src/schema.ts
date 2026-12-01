import type { MessageCodec } from "@arona/core";
import { Effect, Option, Schema } from "effect";
import * as MessageLog from "effect/ui/MessageLog";

type Json = Schema.Json;

const isObject = (value: unknown): value is Record<string, Json> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const resolve = (schema: Json | undefined, definitions: Record<string, Json>): Json | undefined =>
  isObject(schema) && typeof schema.$ref === "string"
    ? definitions[
        schema.$ref
          .slice(schema.$ref.lastIndexOf("/") + 1)
          .replaceAll("~1", "/")
          .replaceAll("~0", "~")
      ]
    : schema;

const literalOf = (schema: Json | undefined): unknown =>
  isObject(schema)
    ? (schema.const ??
      (Array.isArray(schema.enum) && schema.enum.length === 1 ? schema.enum[0] : undefined))
    : undefined;

const tagOf = (schema: Json, definitions: Record<string, Json>): unknown => {
  const resolved = resolve(schema, definitions);
  return isObject(resolved) && isObject(resolved.properties)
    ? literalOf(resolved.properties._tag)
    : undefined;
};

// Cap generated string padding and array items.
const most = 64;

// Other log placeholders do not require secrets.
const holdsPlaceholder = (value: unknown): boolean =>
  typeof value === "object" &&
  value !== null &&
  ((isObject(value) && Object.keys(value).length === 1 && value["~redacted"] === true) ||
    Object.values(value).some(holdsPlaceholder));

const isPlaceholderSchema = (schema: Json): boolean =>
  isObject(schema) &&
  isObject(schema.properties) &&
  Object.keys(schema.properties).length === 1 &&
  literalOf(schema.properties["~redacted"]) === true;

/** A JSON Schema document and its definitions. */
export interface Document {
  readonly schema: Json;
  readonly definitions: Record<string, Json>;
}

/**
 * Builds a candidate, not a validated payload. Prefers the first usable union
 * member and nonempty arrays; recursive references may fall back to [] or None.
 * In redacting mode, rejects annotations that could expose redacted values.
 */
const exampleOf = (
  root: Json,
  definitions: Record<string, Json>,
  redacting = false,
): Json | undefined => {
  const open = new Set<string>();
  let unmasked = false;
  const masks = (node: Json | undefined, seen: Set<Json>): boolean => {
    const schema = resolve(node, definitions);
    if (typeof schema !== "object" || schema === null || seen.has(schema)) {
      return false;
    }
    seen.add(schema);
    return isPlaceholderSchema(schema) || Object.values(schema).some((child) => masks(child, seen));
  };
  const walk = (schema: Json): Json | undefined => {
    if (!isObject(schema)) return undefined;
    if (typeof schema.$ref === "string") {
      const target = resolve(schema, definitions);
      if (open.has(schema.$ref) || target === undefined) return undefined;
      open.add(schema.$ref);
      const out = walk(target);
      open.delete(schema.$ref);
      return out;
    }
    if ("const" in schema) return schema.const;
    if (Array.isArray(schema.enum)) return schema.enum[0];
    const examples = Array.isArray(schema.examples) ? schema.examples : undefined;
    const annotated = examples !== undefined && examples.length > 0;
    if (annotated || "default" in schema) {
      if (redacting && masks(schema, new Set())) unmasked = true;
      return annotated ? examples[0] : schema.default;
    }
    const members = schema.anyOf ?? schema.oneOf;
    if (Array.isArray(members)) {
      for (const member of members) {
        const out = walk(member);
        if (out !== undefined) return out;
      }
      return undefined;
    }
    if (Array.isArray(schema.allOf)) {
      const { allOf, ...rest } = schema;
      return walk(Object.assign(rest, ...allOf));
    }
    if (isObject(schema.not)) return undefined;
    const number = (key: string) => (typeof schema[key] === "number" ? schema[key] : undefined);
    switch (schema.type) {
      case "string":
        return "a".repeat(Math.min(number("minLength") ?? 0, most));
      case "number":
      case "integer": {
        let out = Math.max(0, number("minimum") ?? -Infinity);
        const above = number("exclusiveMinimum");
        if (above !== undefined && out <= above) out = above + 1;
        out = Math.min(out, number("maximum") ?? Infinity);
        const below = number("exclusiveMaximum");
        if (below !== undefined && out >= below) out = below - 1;
        return out;
      }
      case "boolean":
        return false;
      case "array": {
        const out: Array<Json> = [];
        for (const item of Array.isArray(schema.prefixItems) ? schema.prefixItems : []) {
          const value = walk(item);
          if (value === undefined) return undefined;
          out.push(value);
        }
        const minItems = number("minItems") ?? 0;
        // Let the decoder report lengths beyond the cap.
        const length = Math.min(
          Math.max(out.length + 1, minItems),
          number("maxItems") ?? Infinity,
          out.length + most,
        );
        if (out.length < length) {
          const value = walk(schema.items ?? {});
          if (value === undefined) {
            return out.length < minItems ? undefined : out;
          }
          while (out.length < length) out.push(value);
        }
        return out;
      }
      case "object": {
        const out: Record<string, Json> = {};
        const required = Array.isArray(schema.required) ? schema.required : [];
        const properties = isObject(schema.properties) ? schema.properties : {};
        for (const key of Object.keys(properties)) {
          const value = walk(properties[key]!);
          if (value !== undefined) out[key] = value;
          else if (required.includes(key)) return undefined;
        }
        if (Object.keys(properties).length === 0 && isObject(schema.additionalProperties)) {
          const value = walk(schema.additionalProperties);
          if (value !== undefined) out.key = value;
        }
        return out;
      }
      default:
        return null;
    }
  };
  const out = walk(root);
  return unmasked ? undefined : out;
};

/**
 * The JSON codec `dispatch` decodes with.
 *
 * The assertion only erases `Schema.Top`'s service channel. A JSON codec
 * decodes and encodes without services, and this stays the single place that
 * depends on that erasure.
 */
export const codecOf = (schema: Schema.Top): Schema.Codec<unknown> =>
  Schema.toCodecJson(schema as Schema.Codec<unknown>);

/** The JSON Schema document for a message Schema. */
export const documentOf = (schema: Schema.Top): Document => {
  const document = Schema.toJsonSchemaDocument(Schema.toCodecJson(schema));
  return {
    schema: Schema.decodeUnknownSync(Schema.Json)(document.schema),
    definitions: Object.fromEntries(
      Object.entries(document.definitions).map(([name, definition]) => [
        name,
        Schema.decodeUnknownSync(Schema.Json)(definition),
      ]),
    ),
  };
};

/** The union members of a Schema, or the schema itself when it is not a union. */
export const membersOf = (document: Document): ReadonlyArray<Json> => {
  const root = resolve(document.schema, document.definitions);
  return isObject(root) && Array.isArray(root.anyOf) ? root.anyOf : [document.schema];
};

/** One dispatch candidate, either ready to send or with the reason it is not. */
export interface Example {
  readonly tag?: string;
  readonly message?: Json;
  readonly invalid?: string;
  readonly redacted?: boolean;
}

export interface MessageSchema {
  readonly schema: Json;
  readonly definitions: Record<string, Json>;
  readonly examples: ReadonlyArray<Example>;
}

/**
 * Builds the dispatch schema and a candidate example per message `_tag`,
 * validating each with the same decoder that `Dispatch` uses.
 */
export const messageSchema = (
  schema: MessageCodec,
  tag: string | undefined,
): Effect.Effect<MessageSchema, string> =>
  Effect.suspend(() => {
    const document = documentOf(schema);
    const members = membersOf(document);
    const tags = members.map((member) => tagOf(member, document.definitions));
    const index = tag === undefined ? -1 : tags.indexOf(tag);
    if (tag !== undefined && index === -1) {
      return Effect.fail(
        "No message _tag " +
          tag +
          ". The tags are " +
          tags.filter((candidate) => typeof candidate === "string").join(", ") +
          ".",
      );
    }
    const decode = Schema.decodeUnknownEffect(codecOf(schema));
    const redactedSchema = MessageLog.redactSchema(schema);
    const encodeRedacted =
      redactedSchema === schema ? undefined : Schema.encodeUnknownEffect(codecOf(redactedSchema));
    // Build lazily when decoding or redacted encoding fails.
    let redacted: Document | undefined;
    const example = (i: number): Effect.Effect<Example> => {
      const name = tags[i];
      const none = (invalid: string): Example => ({
        ...(typeof name === "string" ? { tag: name } : {}),
        invalid,
      });
      const candidate = exampleOf(members[i]!, document.definitions);
      if (candidate === undefined) {
        return Effect.succeed(none("No value fits this schema."));
      }
      // Validate the JSON round-trip too: serialization turns -0 into 0.
      const message = Schema.decodeUnknownSync(Schema.Json)(JSON.parse(JSON.stringify(candidate)));
      const tagged = typeof name === "string" ? { tag: name } : {};
      const entry = (shown: unknown, status?: { invalid: string }): Example => {
        if (shown === undefined) {
          return none(
            "No safe example: a Schema.Redacted's value here comes from an " +
              "example or default that can't be redacted.",
          );
        }
        if (holdsPlaceholder(shown)) {
          const encoded = Schema.decodeUnknownOption(Schema.Json)(shown);
          return Option.isSome(encoded)
            ? { ...tagged, message: encoded.value, redacted: true, ...status }
            : none("No JSON example for a redacted value.");
        }
        return { ...tagged, message, ...status };
      };
      // Fall back to the redacting schema if decoding or encoding fails.
      const walked = (status?: { invalid: string }): Example => {
        if (encodeRedacted === undefined) return { message, ...status };
        redacted ??= documentOf(redactedSchema);
        return entry(exampleOf(membersOf(redacted)[i]!, redacted.definitions, true), status);
      };
      return decode(message, { errors: "all" }).pipe(
        Effect.matchEffect({
          onFailure: (error) => Effect.succeed(walked({ invalid: error.message })),
          onSuccess: (value) =>
            encodeRedacted === undefined
              ? Effect.succeed({ ...tagged, message })
              : Effect.match(encodeRedacted(value), {
                  onFailure: () => walked(),
                  onSuccess: (shown) => entry(shown),
                }),
        }),
      );
    };
    return Effect.map(
      Effect.forEach(tag === undefined ? members.map((_, i) => i) : [index], example),
      (examples) => ({
        schema: tag === undefined ? document.schema : members[index]!,
        definitions: document.definitions,
        examples,
      }),
    );
  });
