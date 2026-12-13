import { CodedErrorFields } from "@arona/core";
import { Option, Result, Schema } from "effect";

/**
 * Telegram rejects `callback_data` longer than 64 bytes.
 *
 * Arona keeps the whole envelope inside that budget so no button is ever
 * silently dropped by the Bot API. The limit is exported so hosts and tests
 * read the same number.
 */
export const MAX_CALLBACK_DATA_BYTES = 64;

/** The versioned prefix that marks an Arona callback. */
export const CALLBACK_DATA_PREFIX = "tg1";

/** The separator between the prefix, the root key and the interaction key. */
export const CALLBACK_DATA_SEPARATOR = ".";

/**
 * The callback data layout:
 *
 * ```text
 * tg1.<root>.<key>
 * ```
 *
 * - `tg1` is the version. A future encoding can use `tg2` and old buttons keep
 *   decoding with the old rules.
 * - `root` is the message root's short key (the host prefix, 1-16 chars from
 *   `[A-Za-z0-9_-]`). It lets the router find the live root without walking
 *   every message, and keeps two roots' keys from colliding.
 * - `key` is the interaction id Arona assigned to the node. Without a session
 *   it is `<prefix>-<n>`; with a session it is the core interaction id
 *   `ar1.<session>.<version>.<key>`, so a cold process can find the record.
 *
 * Both parts are restricted to URL-safe ASCII, so the UTF-8 byte length equals
 * the character length and `encode` can check the limit exactly.
 */
export const callbackDataSchema = Schema.Struct({
  root: Schema.String.pipe(Schema.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,16}$/))),
  key: Schema.String.pipe(Schema.check(Schema.isPattern(/^[A-Za-z0-9_.:-]{1,58}$/))),
});

/** The parts a callback carries: a root key and an interaction key. */
export type CallbackData = typeof callbackDataSchema.Type;

/** Callback data could not be built or read. */
export class CallbackDataError extends Schema.TaggedError<
  CallbackDataError,
  { readonly brand: unique symbol }
>()("CallbackDataError", {
  message: Schema.String,
  lengthBytes: Schema.Finite,
  ...CodedErrorFields,
}) {}

const utf8Length = (value: string): number => new TextEncoder().encode(value).length;

const invalid = (message: string, lengthBytes: number): CallbackDataError =>
  new CallbackDataError({
    message,
    lengthBytes,
    code: "telegram/callback-data",
    repair:
      "Shorten the custom id or use the session-bound form; Telegram allows 64 bytes of callback data.",
  });

/**
 * Builds the `callback_data` for one rendered interaction.
 *
 * Returns a `Result` instead of throwing: the host reports the failure as a
 * message-target error, so an oversized id never reaches Telegram.
 */
export const encodeCallbackData = (
  parts: CallbackData,
): Result.Result<string, CallbackDataError> => {
  const value = `${CALLBACK_DATA_PREFIX}${CALLBACK_DATA_SEPARATOR}${parts.root}${CALLBACK_DATA_SEPARATOR}${parts.key}`;
  const lengthBytes = utf8Length(value);
  if (lengthBytes > MAX_CALLBACK_DATA_BYTES) {
    return Result.fail(
      invalid(
        `Callback data is ${lengthBytes} bytes; Telegram allows ${MAX_CALLBACK_DATA_BYTES}`,
        lengthBytes,
      ),
    );
  }
  const decoded = Option.getOrUndefined(Schema.decodeOption(callbackDataSchema)(parts));
  if (decoded === undefined) {
    return Result.fail(
      invalid(
        "Callback data parts must be URL-safe ASCII: root 1-16 chars from [A-Za-z0-9_-], key 1-58 chars from [A-Za-z0-9_.:-]",
        lengthBytes,
      ),
    );
  }
  return Result.succeed(value);
};

const callbackDataPattern = /^tg1\.([A-Za-z0-9_-]{1,16})\.([A-Za-z0-9_.:-]{1,58})$/;

/**
 * Reads Arona callback data, or `undefined` for a foreign or malformed value.
 *
 * A button with foreign data is treated as stale: the router answers the
 * callback so the client stops spinning, and ignores it.
 */
export const decodeCallbackData = (value: string | null | undefined): CallbackData | undefined => {
  if (typeof value !== "string" || value.length === 0) return undefined;
  if (utf8Length(value) > MAX_CALLBACK_DATA_BYTES) return undefined;
  const match = callbackDataPattern.exec(value);
  if (match === null) return undefined;
  const root = match[1];
  const key = match[2];
  if (root === undefined || key === undefined) return undefined;
  return Option.getOrUndefined(Schema.decodeOption(callbackDataSchema)({ root, key }));
};
