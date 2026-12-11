import { Duration, Effect, FileSystem, Option, Path } from "effect";
import { ChildProcess } from "effect/process";
import type { ChildProcessSpawner } from "effect/process";
import { cliError, CliError } from "./errors";

export interface ChildOptions {
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}

const executable = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const info = yield* fs.stat(file).pipe(Effect.option);
  return Option.isSome(info) && info.value.type === "File" && (info.value.mode & 0o111) !== 0;
});

/** Searches `node_modules/.bin` from `root` upwards, then PATH. */
export const resolveBinary = Effect.fnUntraced(function* (root: string, name: string) {
  const path = yield* Path.Path;
  const candidates = process.platform === "win32" ? [`${name}.cmd`, `${name}.exe`, name] : [name];

  let directory = path.resolve(root);
  for (;;) {
    for (const candidate of candidates) {
      const file = path.join(directory, "node_modules", ".bin", candidate);
      if (yield* executable(file)) return file;
    }
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }

  for (const entry of (process.env["PATH"] ?? "").split(process.platform === "win32" ? ";" : ":")) {
    if (entry === "") continue;
    for (const candidate of candidates) {
      const file = path.join(entry, candidate);
      if (yield* executable(file)) return file;
    }
  }
  return undefined;
});

/** Runs a command to completion, stopping it if the CLI is interrupted. */
export const runForeground = Effect.fnUntraced(function* (
  argv: ReadonlyArray<string>,
  options: ChildOptions,
): Effect.fn.Return<number, CliError, ChildProcessSpawner.ChildProcessSpawner> {
  const [command, ...args] = argv;
  if (command === undefined) {
    return yield* cliError("No command to run");
  }

  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(options.env ?? {})) {
    if (value !== undefined) env[key] = value;
  }

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* Effect.acquireRelease(
        ChildProcess.make(command, [...args], {
          cwd: options.cwd,
          env,
          extendEnv: true,
          stdin: "inherit",
          stdout: "inherit",
          stderr: "inherit",
        }).pipe(
          Effect.mapError((cause) =>
            cliError(
              `Could not start ${command}`,
              cause,
              "Run `arona doctor` to check the project, or reinstall its dependencies.",
            ),
          ),
        ),
        (child) =>
          child
            .kill({ killSignal: "SIGTERM", forceKillAfter: Duration.seconds(2) })
            .pipe(Effect.ignore),
      );

      return yield* handle.exitCode.pipe(
        Effect.map((code) => Number(code)),
        Effect.mapError((cause) =>
          cliError(`Waiting for ${command} failed`, cause, "Check the process output, then retry."),
        ),
      );
    }),
  );
});

/** Runs a command and fails the CLI when it exits non-zero. */
export const runChecked = Effect.fnUntraced(function* (
  argv: ReadonlyArray<string>,
  options: ChildOptions,
  description: string,
): Effect.fn.Return<void, CliError, ChildProcessSpawner.ChildProcessSpawner> {
  const code = yield* runForeground(argv, options);
  if (code !== 0) {
    return yield* cliError(
      `${description} exited with code ${code}`,
      new Error(`${argv.join(" ")} exited with ${code}`),
      `Run the command yourself to see the full log: ${argv.join(" ")}`,
    );
  }
});
