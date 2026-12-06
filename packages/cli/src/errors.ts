import { Effect, Schema } from "effect";

/**
 * A CLI operation failed in a way the command knows how to explain.
 *
 * `fix` is the exact command or portal step the user runs next, so every
 * failure can end with something actionable instead of a stack trace.
 */
export class CliError extends Schema.TaggedError<
  CliError,
  {
    readonly message: string;
    readonly cause: unknown;
    readonly fix: string | undefined;
  }
>()("CliError", {
  message: Schema.String,
  cause: Schema.Defect(),
  fix: Schema.optional(Schema.String),
}) {}

/** Builds a CLI error without repeating the cause plumbing at every boundary. */
export const cliError = (message: string, cause?: unknown, fix?: string): CliError =>
  new CliError({
    message,
    cause: cause ?? new Error(message),
    ...(fix === undefined ? {} : { fix }),
  });

/** Wraps a promise that can fail into the CLI error channel. */
export const attempt = <A>(
  message: string,
  run: () => Promise<A>,
  fix?: string,
): Effect.Effect<A, CliError> =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => cliError(message, cause, fix),
  });
