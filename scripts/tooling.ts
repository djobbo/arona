import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/**
 * Shared child-process helpers for release scripts. Every command goes through
 * the Effect spawner so failures stay in a typed error channel.
 */

export class ToolingError extends Schema.TaggedError<
  ToolingError,
  { readonly brand: unique symbol }
>()("ToolingError", {
  message: Schema.String,
  cause: Schema.optional(Schema.String),
}) {}

export const commandText = (command: string, args: ReadonlyArray<string>): string =>
  [command, ...args].join(" ");

const failure = (command: string, args: ReadonlyArray<string>, cause: string) =>
  new ToolingError({ message: `Could not run ${commandText(command, args)}`, cause });

/** Runs a command with inherited stdio and fails on a non-zero exit code. */
export const runInherited = Effect.fnUntraced(function* (
  command: string,
  args: ReadonlyArray<string>,
  cwd: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const code = yield* spawner
    .exitCode(
      ChildProcess.make(command, args, {
        cwd,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      }),
    )
    .pipe(Effect.mapError((cause) => failure(command, args, cause.message)));
  if (code !== ChildProcessSpawner.ExitCode(0)) {
    return yield* new ToolingError({
      message: `${commandText(command, args)} exited with ${code}`,
    });
  }
});

/** Runs a command with ignored stdio and reports whether it succeeded. */
export const runSucceeds = Effect.fnUntraced(function* (
  command: string,
  args: ReadonlyArray<string>,
  cwd: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const code = yield* spawner
    .exitCode(
      ChildProcess.make(command, args, {
        cwd,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      }),
    )
    .pipe(Effect.mapError((cause) => failure(command, args, cause.message)));
  return code === ChildProcessSpawner.ExitCode(0);
});
