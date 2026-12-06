import { CodedErrorFields } from "@arona/core";
import { Schema } from "effect";

/** A Slack client operation failed. */
export class SlackClientError extends Schema.TaggedError<
  SlackClientError,
  { readonly brand: unique symbol }
>()("SlackClientError", {
  operation: Schema.String,
  message: Schema.String,
  cause: Schema.Defect(),
  ...CodedErrorFields,
}) {}
