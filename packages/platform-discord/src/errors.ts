import { Schema } from "effect";

/** A Discord message or interaction operation failed. */
export class DiscordMessageError extends Schema.TaggedError<
  DiscordMessageError,
  { readonly brand: unique symbol }
>()("DiscordMessageError", {
  operation: Schema.String,
  message: Schema.String,
  cause: Schema.Defect(),
  code: Schema.optional(Schema.String),
  repair: Schema.optional(Schema.String),
}) {}
