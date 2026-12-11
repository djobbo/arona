import { CodedErrorFields } from "@arona/core";
import { Schema } from "effect";

/** A Google Chat transport operation failed. */
export class GoogleChatTransportError extends Schema.TaggedError<
  GoogleChatTransportError,
  { readonly brand: unique symbol }
>()("GoogleChatTransportError", {
  operation: Schema.String,
  message: Schema.String,
  cause: Schema.Defect(),
  /** Whether retrying the same operation can help. */
  retryable: Schema.Boolean,
  ...CodedErrorFields,
}) {}

/** Creates a transport error with a stable code and repair hint. */
export const googleChatTransportError = (
  operation: string,
  message: string,
  cause: unknown,
  options: {
    readonly code?: string | undefined;
    readonly repair?: string | undefined;
    readonly retryable?: boolean | undefined;
  } = {},
): GoogleChatTransportError =>
  new GoogleChatTransportError({
    operation,
    message,
    cause,
    retryable: options.retryable ?? false,
    ...(options.code === undefined ? {} : { code: options.code }),
    ...(options.repair === undefined ? {} : { repair: options.repair }),
  });
