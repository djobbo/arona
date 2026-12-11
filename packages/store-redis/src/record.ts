import { MessageSessionSchema, SessionStoreError, storeError } from "@arona/core";
import { Effect, Schema } from "effect";

/**
 * The stored envelope. `rev` is an internal compare-and-set revision that
 * changes on every write, including writes that do not bump the interaction
 * version (`attachMessage`, `setState`). `session` is the public record.
 */
export const SessionRecordSchema = Schema.Struct({
  rev: Schema.Int,
  session: MessageSessionSchema,
});
export type SessionRecord = typeof SessionRecordSchema.Type;

const recordFromJson = Schema.fromJsonString(SessionRecordSchema);
const recordPageFromJson = Schema.fromJsonString(Schema.Array(Schema.String));

/** Decodes one stored envelope, rejecting records written by another schema. */
export const decodeRecord = (text: string): Effect.Effect<SessionRecord, SessionStoreError> =>
  Schema.decodeEffect(recordFromJson)(text).pipe(
    Effect.mapError((cause) => storeError("Redis session record is invalid", cause)),
  );

/** Encodes one envelope for storage. */
export const encodeRecord = (record: SessionRecord): Effect.Effect<string, SessionStoreError> =>
  Schema.encodeEffect(recordFromJson)(record).pipe(
    Effect.mapError((cause) => storeError("Redis session record could not be encoded", cause)),
  );

/**
 * Decodes the page of raw envelopes returned by the list script. The script
 * returns the stored JSON strings unchanged, so Lua never re-encodes a caller's
 * `props` or `state` through cjson.
 */
export const decodeRecordPage = (
  text: string,
): Effect.Effect<ReadonlyArray<SessionRecord>, SessionStoreError> =>
  Schema.decodeEffect(recordPageFromJson)(text).pipe(
    Effect.mapError((cause) => storeError("Redis session page is invalid", cause)),
    Effect.flatMap((records) => Effect.forEach(records, decodeRecord, { concurrency: 1 })),
  );
