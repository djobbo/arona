import { CodedErrorFields } from "@arona/core";
import { Schema } from "effect";

/** A Slack transport operation failed. */
export class SlackError extends Schema.TaggedError<SlackError, { readonly brand: unique symbol }>()(
  "SlackError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.Defect(),
    /** Whether reconnecting or retrying the same operation can help. */
    retryable: Schema.Boolean,
    ...CodedErrorFields,
  },
) {}

/** Creates a transport error with a stable code and repair hint. */
export const slackError = (
  operation: string,
  message: string,
  cause: unknown,
  options: {
    readonly code?: string | undefined;
    readonly repair?: string | undefined;
    readonly retryable?: boolean | undefined;
  } = {},
): SlackError =>
  new SlackError({
    operation,
    message,
    cause,
    retryable: options.retryable ?? false,
    ...(options.code === undefined ? {} : { code: options.code }),
    ...(options.repair === undefined ? {} : { repair: options.repair }),
  });
