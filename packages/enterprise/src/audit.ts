import {
  Chunk,
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
  SynchronizedRef,
} from "effect";
import { Digest, SecureRandom } from "effect/crypto";

/**
 * An append-only, hash-chained audit log.
 *
 * Every record includes the hash of the previous record. The log detects
 * edits, reordering and gaps when {@link verifyChain} runs. It is
 * tamper-evident, not tamper-proof: anchor the latest hash in storage the
 * application cannot rewrite.
 */

/** The hash that precedes the first record. */
export const GENESIS_HASH = "0".repeat(64);

export const AuditOutcome = Schema.Literals(["allow", "deny"]);
export type AuditOutcome = typeof AuditOutcome.Type;

/** Who caused an audited action. */
export class AuditActor extends Schema.Class<AuditActor, { readonly brand: unique symbol }>(
  "AuditActor",
)({
  id: Schema.NonEmptyString,
  kind: Schema.Literals(["user", "service", "system"]),
  displayName: Schema.optionalKey(Schema.String),
}) {}

/** A redaction policy for audit details. */
export class RedactionPolicy extends Schema.Class<
  RedactionPolicy,
  { readonly brand: unique symbol }
>("RedactionPolicy")({
  /**
   * Dot-separated paths into `details`. `*` matches one object key or array
   * index, for example `credentials.*` or `items.*.token`.
   */
  paths: Schema.Array(Schema.NonEmptyString),
  /** Replacement text. Defaults to `[REDACTED]`. */
  mask: Schema.optionalKey(Schema.NonEmptyString),
}) {}

export const DEFAULT_REDACTION_MASK = "[REDACTED]";

const isJsonArray = (value: Schema.Json): value is Schema.JsonArray => Array.isArray(value);

const isJsonObject = (value: Schema.Json): value is Schema.JsonObject => Predicate.isObject(value);

export interface RedactionResult {
  readonly value: Schema.Json;
  /** The concrete paths that were redacted, in traversal order. */
  readonly paths: ReadonlyArray<string>;
}

const immutableActor = (actor: AuditActor): AuditActor =>
  Object.freeze(
    new AuditActor({
      id: actor.id,
      kind: actor.kind,
      ...(actor.displayName === undefined ? {} : { displayName: actor.displayName }),
    }),
  );

/** Copies and deep-freezes a JSON value so a record cannot change later. */
const immutableJson = (value: Schema.Json): Schema.Json => {
  if (isJsonArray(value)) return Object.freeze(value.map(immutableJson));
  if (isJsonObject(value)) {
    const output: Record<string, Schema.Json> = {};
    for (const key of Object.keys(value)) {
      // Never let an untrusted key mutate the object's prototype.
      if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
      output[key] = immutableJson(value[key] ?? null);
    }
    return Object.freeze(output);
  }
  return value;
};

/**
 * Replaces every value whose path matches the policy. Redacting a parent
 * removes the whole subtree. The input value is never mutated.
 */
export const redact = (policy: RedactionPolicy, value: Schema.Json): RedactionResult => {
  const patterns = policy.paths.map((path) =>
    path.split(".").filter((segment) => segment.length > 0),
  );
  const mask = policy.mask ?? DEFAULT_REDACTION_MASK;
  const paths: Array<string> = [];

  const matches = (path: ReadonlyArray<string>): boolean =>
    patterns.some(
      (pattern) =>
        pattern.length === path.length &&
        pattern.every((segment, index) => segment === "*" || segment === path[index]),
    );

  const walk = (current: Schema.Json, path: ReadonlyArray<string>): Schema.Json => {
    if (path.length > 0 && matches(path)) {
      paths.push(path.join("."));
      return mask;
    }
    if (isJsonArray(current)) {
      return current.map((item, index) => walk(item, [...path, index.toString(10)]));
    }
    if (isJsonObject(current)) {
      const output: Record<string, Schema.Json> = {};
      for (const key of Object.keys(current).sort()) {
        if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
        output[key] = walk(current[key] ?? null, [...path, key]);
      }
      return output;
    }
    return current;
  };

  return { value: walk(value, []), paths };
};

/** Stable JSON: sorted object keys, no whitespace, recursive. */
const canonicalJson = (value: Schema.Json): string => {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (isJsonArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isJsonObject(value)) {
    const fields = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key] ?? null)}`);
    return `{${fields.join(",")}}`;
  }
  return "null";
};

/** The fields covered by a record's hash. */
interface HashableRecord {
  readonly sequence: number;
  readonly id: string;
  readonly recordedAt: number;
  readonly actor: AuditActor;
  readonly action: string;
  readonly resource: string;
  readonly outcome: AuditOutcome;
  readonly details: Schema.Json;
  readonly redactedPaths: ReadonlyArray<string>;
  readonly previousHash: string;
}

const hashPayload = (record: HashableRecord): string =>
  canonicalJson({
    sequence: record.sequence,
    id: record.id,
    recordedAt: record.recordedAt,
    actor: {
      id: record.actor.id,
      kind: record.actor.kind,
      ...(record.actor.displayName === undefined ? {} : { displayName: record.actor.displayName }),
    },
    action: record.action,
    resource: record.resource,
    outcome: record.outcome,
    details: record.details,
    redactedPaths: [...record.redactedPaths],
    previousHash: record.previousHash,
  });

/** UTF-8 bytes without depending on the host's `TextEncoder`. */
const utf8 = (value: string): Uint8Array => {
  const bytes: Array<number> = [];
  for (const character of value) {
    const code = character.codePointAt(0);
    if (code === undefined) continue;
    if (code <= 0x7f) {
      bytes.push(code);
    } else if (code <= 0x7ff) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code <= 0xffff) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
};

const hashRecord = (
  digest: Digest.Digest["Service"],
  record: HashableRecord,
): Effect.Effect<string> => digest.digestHex(Digest.sha256, utf8(hashPayload(record)));

/** An event supplied by the application before it is appended. */
export class AuditEvent extends Schema.Class<AuditEvent, { readonly brand: unique symbol }>(
  "AuditEvent",
)({
  actor: AuditActor,
  action: Schema.NonEmptyString,
  resource: Schema.NonEmptyString,
  outcome: AuditOutcome,
  details: Schema.optionalKey(Schema.Json),
  /** Overridable for imports and deterministic tests. */
  id: Schema.optionalKey(Schema.NonEmptyString),
  /** Epoch milliseconds. Defaults to the current clock. */
  occurredAt: Schema.optionalKey(Schema.Finite),
}) {}

/** One immutable record in the chain. */
export class AuditRecord extends Schema.Class<AuditRecord, { readonly brand: unique symbol }>(
  "AuditRecord",
)({
  sequence: Schema.Int,
  id: Schema.NonEmptyString,
  recordedAt: Schema.Finite,
  actor: AuditActor,
  action: Schema.NonEmptyString,
  resource: Schema.NonEmptyString,
  outcome: AuditOutcome,
  details: Schema.Json,
  /** Concrete detail paths replaced by the redaction policy. */
  redactedPaths: Schema.Array(Schema.String),
  previousHash: Schema.String,
  hash: Schema.String,
}) {}

/** The result of verifying a chain. */
export class ChainVerification extends Schema.Class<
  ChainVerification,
  { readonly brand: unique symbol }
>("ChainVerification")({
  valid: Schema.Boolean,
  /** Number of records inspected before the result was known. */
  checked: Schema.Int,
  failedAt: Schema.optionalKey(Schema.Int),
  reason: Schema.optionalKey(Schema.String),
}) {}

export const AuditQuery = Schema.Struct({
  actorId: Schema.optionalKey(Schema.NonEmptyString),
  action: Schema.optionalKey(Schema.NonEmptyString),
  resource: Schema.optionalKey(Schema.NonEmptyString),
  outcome: Schema.optionalKey(AuditOutcome),
  /** Inclusive lower bound on `recordedAt`, epoch milliseconds. */
  from: Schema.optionalKey(Schema.Finite),
  /** Inclusive upper bound on `recordedAt`, epoch milliseconds. */
  to: Schema.optionalKey(Schema.Finite),
  /** Opaque cursor from {@link AuditPage.nextCursor}. */
  cursor: Schema.optionalKey(Schema.NonEmptyString),
  limit: Schema.optionalKey(Schema.Int),
});
export type AuditQuery = typeof AuditQuery.Type;

export class AuditPage extends Schema.Class<AuditPage, { readonly brand: unique symbol }>(
  "AuditPage",
)({
  records: Schema.Array(AuditRecord),
  nextCursor: Schema.optionalKey(Schema.String),
  hasMore: Schema.Boolean,
}) {}

export class AuditQueryError extends Schema.TaggedError<
  AuditQueryError,
  { readonly brand: unique symbol }
>()("AuditQueryError", {
  message: Schema.String,
  code: Schema.Literals(["invalid_cursor"]),
}) {}

export const AuditFormat = Schema.Literals(["json", "ndjson"]);
export type AuditFormat = typeof AuditFormat.Type;

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 500;

const normalizeLimit = (limit: number | undefined): number => {
  if (limit === undefined) return DEFAULT_PAGE_SIZE;
  return Math.min(Math.max(1, limit), MAX_PAGE_SIZE);
};

const parseCursor = (cursor: string | undefined): Effect.Effect<number, AuditQueryError> => {
  if (cursor === undefined) return Effect.succeed(0);
  if (!/^(0|[1-9][0-9]*)$/.test(cursor)) {
    return Effect.fail(
      new AuditQueryError({
        message: "Audit cursor is not a sequence number.",
        code: "invalid_cursor",
      }),
    );
  }
  const value = Number.parseInt(cursor, 10);
  if (!Number.isSafeInteger(value)) {
    return Effect.fail(
      new AuditQueryError({
        message: "Audit cursor is out of range.",
        code: "invalid_cursor",
      }),
    );
  }
  return Effect.succeed(value);
};

const matchesQuery = (record: AuditRecord, query: AuditQuery): boolean => {
  if (query.actorId !== undefined && record.actor.id !== query.actorId) return false;
  if (query.action !== undefined && record.action !== query.action) return false;
  if (query.resource !== undefined && record.resource !== query.resource) return false;
  if (query.outcome !== undefined && record.outcome !== query.outcome) return false;
  if (query.from !== undefined && record.recordedAt < query.from) return false;
  if (query.to !== undefined && record.recordedAt > query.to) return false;
  return true;
};

const verifyChainWith = (
  digest: Digest.Digest["Service"],
  records: ReadonlyArray<AuditRecord>,
): Effect.Effect<ChainVerification> =>
  Effect.gen(function* () {
    let previousHash = GENESIS_HASH;
    let expectedSequence = 1;

    for (const record of records) {
      if (record.sequence !== expectedSequence) {
        return new ChainVerification({
          valid: false,
          checked: expectedSequence - 1,
          failedAt: record.sequence,
          reason: `Expected sequence ${expectedSequence}.`,
        });
      }
      if (record.previousHash !== previousHash) {
        return new ChainVerification({
          valid: false,
          checked: expectedSequence - 1,
          failedAt: record.sequence,
          reason: "Previous hash does not match the prior record.",
        });
      }
      const hash = yield* hashRecord(digest, record);
      if (hash !== record.hash) {
        return new ChainVerification({
          valid: false,
          checked: expectedSequence - 1,
          failedAt: record.sequence,
          reason: "Record hash does not match its contents.",
        });
      }
      previousHash = record.hash;
      expectedSequence += 1;
    }

    return new ChainVerification({ valid: true, checked: records.length });
  });

/** Verifies a chain independently of a running log. */
export const verifyChain = (
  records: ReadonlyArray<AuditRecord>,
): Effect.Effect<ChainVerification, never, Digest.Digest> =>
  Effect.gen(function* () {
    const digest = yield* Digest.Digest;
    return yield* verifyChainWith(digest, records);
  });

const encodedRecords = (records: ReadonlyArray<AuditRecord>): ReadonlyArray<unknown> =>
  Schema.encodeSync(Schema.Array(AuditRecord))(records);

/** Serialises a chain for an auditor. Both formats include hashes. */
export const exportRecords = (
  records: ReadonlyArray<AuditRecord>,
  format: AuditFormat = "json",
): string => {
  const encoded = encodedRecords(records);
  if (format === "ndjson") {
    return (
      encoded.map((record) => JSON.stringify(record)).join("\n") +
      (encoded.length === 0 ? "" : "\n")
    );
  }
  return JSON.stringify(encoded);
};

export interface AuditLogOptions {
  readonly redaction?: RedactionPolicy | undefined;
}

export interface AuditLogShape {
  /** Appends one event after applying the redaction policy. */
  readonly append: (event: AuditEvent) => Effect.Effect<AuditRecord>;
  /** Queries records with stable sequence-cursor pagination. */
  readonly query: (query?: AuditQuery) => Effect.Effect<AuditPage, AuditQueryError>;
  /** Recomputes every hash in the chain. */
  readonly verify: Effect.Effect<ChainVerification>;
  /** Exports the whole chain, redaction already applied. */
  readonly exportLog: (format?: AuditFormat) => Effect.Effect<string>;
  /** An immutable snapshot for anchoring or external verification. */
  readonly snapshot: Effect.Effect<ReadonlyArray<AuditRecord>>;
}

/**
 * Builds an in-memory audit log. Durable deployments persist every appended
 * record in the same transaction as the action it describes, then anchor the
 * latest hash externally.
 */
export const makeAuditLog = (
  options: AuditLogOptions = {},
): Effect.Effect<AuditLogShape, never, Digest.Digest> =>
  Effect.gen(function* () {
    const digest = yield* Digest.Digest;
    const state = yield* SynchronizedRef.make(Chunk.empty<AuditRecord>());

    const append = (event: AuditEvent): Effect.Effect<AuditRecord> =>
      Effect.gen(function* () {
        const recordedAt = event.occurredAt ?? (yield* Clock.currentTimeMillis);
        const redacted =
          options.redaction === undefined
            ? { value: event.details ?? null, paths: [] }
            : redact(options.redaction, event.details ?? null);
        const details = immutableJson(redacted.value);
        const suffix = SecureRandom.uuidV4Unsafe();

        return yield* SynchronizedRef.modifyEffect(state, (current) =>
          Effect.gen(function* () {
            const sequence = Chunk.size(current) + 1;
            const previous = Chunk.last(current);
            const previousHash = Option.match(previous, {
              onNone: () => GENESIS_HASH,
              onSome: (record) => record.hash,
            });
            const id = event.id ?? `${sequence.toString(36)}-${suffix}`;

            const base: HashableRecord = {
              sequence,
              id,
              recordedAt,
              actor: immutableActor(event.actor),
              action: event.action,
              resource: event.resource,
              outcome: event.outcome,
              details,
              redactedPaths: Object.freeze([...redacted.paths]),
              previousHash,
            };
            const hash = yield* hashRecord(digest, base);
            const record = new AuditRecord({ ...base, hash });
            Object.freeze(record.actor);
            Object.freeze(record.redactedPaths);
            return [Object.freeze(record), Chunk.append(current, record)] as const;
          }),
        );
      });

    const query = (input: AuditQuery = {}): Effect.Effect<AuditPage, AuditQueryError> =>
      Effect.gen(function* () {
        const cursor = yield* parseCursor(input.cursor);
        const records = Chunk.toReadonlyArray(yield* SynchronizedRef.get(state));
        const matching = records.filter(
          (record) => record.sequence > cursor && matchesQuery(record, input),
        );
        const limit = normalizeLimit(input.limit);
        const page = matching.slice(0, limit);
        const last = page[page.length - 1];
        const hasMore = matching.length > page.length;
        const nextCursor = hasMore && last !== undefined ? last.sequence.toString(10) : undefined;
        return new AuditPage({
          records: page,
          ...(nextCursor === undefined ? {} : { nextCursor }),
          hasMore,
        });
      });

    return AuditLog.of({
      append,
      query,
      verify: Effect.flatMap(SynchronizedRef.get(state), (records) =>
        verifyChainWith(digest, Chunk.toReadonlyArray(records)),
      ),
      exportLog: (format = "json") =>
        Effect.map(SynchronizedRef.get(state), (records) =>
          exportRecords(Chunk.toReadonlyArray(records), format),
        ),
      snapshot: Effect.map(SynchronizedRef.get(state), Chunk.toReadonlyArray),
    });
  });

/** The audit log service. Provide `Digest.layerWebCrypto` to run it. */
export class AuditLog extends Context.Service<AuditLog, AuditLogShape>()(
  "@arona/enterprise/AuditLog",
) {
  static readonly layer = (
    options: AuditLogOptions = {},
  ): Layer.Layer<AuditLog, never, Digest.Digest> => Layer.effect(AuditLog, makeAuditLog(options));
}

/** The in-memory log wired to the platform WebCrypto implementation. */
export const layerWebCrypto: Layer.Layer<AuditLog> = AuditLog.layer().pipe(
  Layer.provide(Digest.layerWebCrypto),
);
