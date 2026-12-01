import path from "node:path";
import dotenv from "dotenv";
import { Effect } from "effect";
import { Argument, CliError as EffectCliError, Command } from "effect/cli";
import { build } from "./build";
import { dev, type CliError } from "./dev";

export { CliError } from "./dev";

export interface CliDependencies {
  readonly dev?: typeof dev;
  readonly build?: typeof build;
  /** Extra environment for the bot process the dev watcher starts. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}

const resolveEntry = (entry: string): string => path.resolve(process.cwd(), entry);

const makeBuildCommand = (dependencies: CliDependencies) =>
  Command.make(
    "build",
    {
      entry: Argument.String("entry-point").pipe(
        Argument.withDescription("Entry point file for the bot"),
      ),
    },
    ({ entry }) => (dependencies.build ?? build)(resolveEntry(entry)),
  ).pipe(Command.withDescription("Build the bot for production."));

const makeDevCommand = (dependencies: CliDependencies) =>
  Command.make(
    "dev",
    {
      entry: Argument.String("entry-point").pipe(
        Argument.withDescription("Entry point file for the bot"),
      ),
    },
    ({ entry }) => {
      const handler = dependencies.dev ?? dev;
      const running =
        dependencies.env === undefined
          ? handler(resolveEntry(entry))
          : handler(resolveEntry(entry), { env: dependencies.env });
      return running.pipe(
        Effect.flatMap((handle) => handle.wait),
        Effect.scoped,
      );
    },
  ).pipe(Command.withDescription("Start the development watcher."));

/** The root `arona` command, with injectable handlers for tests. */
export const makeCommand = (dependencies: CliDependencies = {}) =>
  Command.make("arona").pipe(
    Command.withDescription("Build and run Effect UI chat bots."),
    Command.withSubcommands([makeDevCommand(dependencies), makeBuildCommand(dependencies)]),
  );

/**
 * Runs the `arona` CLI from an argument array.
 *
 * Arguments are the process arguments after the executable name, so tests can
 * pass `["build", "src/index.ts"]` directly.
 */
export const run = (
  argv: ReadonlyArray<string> = process.argv.slice(2),
  dependencies: CliDependencies = {},
): Effect.Effect<void, CliError | EffectCliError.CliError, Command.Environment> =>
  Effect.gen(function* () {
    yield* Effect.sync(() => {
      dotenv.config({ path: path.resolve(process.cwd(), ".env") });
    });
    yield* Command.runWith(makeCommand(dependencies), { version: "0.0.0-dev" })(argv);
  });

/** The executable entry point used by `bin/cli.js`. */
export const main: ReturnType<typeof run> = Effect.suspend(() => run());
