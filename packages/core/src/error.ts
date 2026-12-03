import { Schema } from "effect";

/**
 * The stable error identity and repair hint shared by Arona's tagged errors.
 *
 * Spread into a `Schema.TaggedError` field record so every adapter declares the
 * same optional pair once:
 *
 * ```ts
 * class MyError extends Schema.TaggedError<MyError, Brand>()("MyError", {
 *   message: Schema.String,
 *   ...CodedErrorFields,
 * }) {}
 * ```
 *
 * `code` is for logs, metrics and API responses; `repair` says what to do next.
 * Tag names and messages stay free to change.
 */
export const CodedErrorFields = {
  code: Schema.optional(Schema.String),
  repair: Schema.optional(Schema.String),
} as const;
