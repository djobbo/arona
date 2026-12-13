import { CodedErrorFields } from "@arona/core";
import { Schema } from "effect";

/** A Teams transport operation failed. */
export class TeamsTransportError extends Schema.TaggedError<
  TeamsTransportError,
  { readonly brand: unique symbol }
>()("TeamsTransportError", {
  operation: Schema.String,
  message: Schema.String,
  cause: Schema.Defect(),
  /** Whether retrying the same operation can help. */
  retryable: Schema.Boolean,
  ...CodedErrorFields,
}) {}

/** Builds a transport error with a stable code and repair hint. */
export const teamsTransportError = (
  operation: string,
  message: string,
  cause: unknown,
  options: {
    readonly code?: string | undefined;
    readonly repair?: string | undefined;
    readonly retryable?: boolean | undefined;
  } = {},
): TeamsTransportError =>
  new TeamsTransportError({
    operation,
    message,
    cause,
    retryable: options.retryable ?? false,
    ...(options.code === undefined ? {} : { code: options.code }),
    ...(options.repair === undefined ? {} : { repair: options.repair }),
  });
