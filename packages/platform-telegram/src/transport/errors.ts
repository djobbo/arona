import { CodedErrorFields } from "@arona/core";
import { Schema } from "effect";

/** A Telegram transport operation failed. */
export class TelegramError extends Schema.TaggedError<
  TelegramError,
  { readonly brand: unique symbol }
>()("TelegramError", {
  operation: Schema.String,
  message: Schema.String,
  cause: Schema.Defect(),
  /** Whether retrying the same operation can help. */
  retryable: Schema.Boolean,
  /** Telegram's numeric error code, when the Bot API answered. */
  errorCode: Schema.optional(Schema.Finite),
  ...CodedErrorFields,
}) {}

/** Creates a transport error with a stable code and repair hint. */
export const telegramError = (
  operation: string,
  message: string,
  cause: unknown,
  options: {
    readonly code?: string | undefined;
    readonly repair?: string | undefined;
    readonly retryable?: boolean | undefined;
    readonly errorCode?: number | undefined;
  } = {},
): TelegramError =>
  new TelegramError({
    operation,
    message,
    cause,
    retryable: options.retryable ?? false,
    ...(options.errorCode === undefined ? {} : { errorCode: options.errorCode }),
    ...(options.code === undefined ? {} : { code: options.code }),
    ...(options.repair === undefined ? {} : { repair: options.repair }),
  });

/**
 * Whether the Bot API refused an edit because the message already shows it.
 *
 * Telegram has no stable error code for this case, so the description is the
 * only signal. Treating it as success keeps a no-op render from failing the
 * message lifecycle.
 */
export const isNotModified = (error: TelegramError): boolean =>
  /message is not modified/i.test(error.message);
