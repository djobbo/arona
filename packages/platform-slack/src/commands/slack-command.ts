import { Effect, Schema } from "effect";
import type { SlackCommandPayload } from "../types";
import { SlackWebClient } from "../client";

/** A slash command acknowledgement or handler could not complete. */
export class SlackCommandError extends Schema.TaggedError<
  SlackCommandError,
  { readonly brand: unique symbol }
>()("SlackCommandError", {
  operation: Schema.String,
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

/** The handler context for one Slack slash command invocation. */
export interface SlackCommandContext {
  /** The command name without its leading slash. */
  readonly name: string;
  /** The raw command text Slack sent after the command name. */
  readonly text: string;
  /** The full Bolt command payload, including user, channel and trigger id. */
  readonly payload: SlackCommandPayload;
}

/** The manifest entry Slack needs for a slash command. */
export interface SlackCommandManifestEntry {
  readonly command: string;
  readonly description: string;
  readonly usage_hint?: string;
  readonly should_escape?: boolean;
}

export interface SlackCommandOptions {
  /** The description shown in Slack's command picker. */
  readonly description: string;
  /** A short hint such as `[city]` shown after the command. */
  readonly usageHint?: string;
  /** Whether Slack should escape user-provided text before sending it. */
  readonly shouldEscape?: boolean;
}

/** A slash command handler. Errors are logged at the client boundary. */
export type SlackCommandHandler<E> = (
  context: SlackCommandContext,
) => Effect.Effect<void, E, SlackWebClient>;

/** A declarative and executable Slack slash command. */
export interface ImplementedSlackCommand {
  /** The command name without its leading slash. */
  readonly name: string;
  readonly description: string;
  readonly usageHint?: string;
  /** The `features.slash_commands` entry for an app manifest. */
  readonly manifest: SlackCommandManifestEntry;
  /**
   * Acknowledges the Bolt command envelope, then runs the handler. Both
   * failures are logged instead of failing the listener.
   */
  handle(context: SlackCommandContext): Effect.Effect<void, never, SlackWebClient>;
}

const COMMAND_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;

const assertName = (name: string): void => {
  if (!COMMAND_NAME.test(name)) {
    throw new Error(
      `Slack command name "${name}" must be 1-32 lowercase letters, digits, underscores or hyphens`,
    );
  }
};

/** The manifest entry for a command name and options. */
export const manifestEntry = (
  name: string,
  options: SlackCommandOptions,
): SlackCommandManifestEntry => {
  assertName(name);
  return {
    command: `/${name}`,
    description: options.description,
    ...(options.usageHint === undefined ? {} : { usage_hint: options.usageHint }),
    ...(options.shouldEscape === undefined ? {} : { should_escape: options.shouldEscape }),
  };
};

/**
 * Declares a Slack slash command.
 *
 * Slack registers commands in the app manifest or dashboard rather than over
 * an API, so the returned `manifest` entry is what makes the command public.
 * Register the command through `AronaSlackClient.layer({ commands: [...] })`.
 */
export const make = <E>(
  name: string,
  options: SlackCommandOptions,
  handler: SlackCommandHandler<E>,
): ImplementedSlackCommand => {
  const manifest = manifestEntry(name, options);
  return {
    name,
    description: options.description,
    ...(options.usageHint === undefined ? {} : { usageHint: options.usageHint }),
    manifest,
    handle: (context) =>
      Effect.gen(function* () {
        yield* Effect.tryPromise({
          try: () => context.payload.ack(),
          catch: (cause) =>
            new SlackCommandError({
              operation: "ack",
              message: `Slack command /${name} acknowledgement failed`,
              cause,
            }),
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logError(`Slack command /${name} acknowledgement failed`, cause),
          ),
        );
        yield* handler(context).pipe(
          Effect.catchCause((cause) => Effect.logError(`Slack command /${name} failed`, cause)),
        );
      }),
  };
};

/** The declaration API for Slack slash commands. */
export const SlackCommand = { make, manifestEntry } as const;
