import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import { Effect } from "effect";
import { attempt, cliError, CliError } from "./errors";

/** A child process the CLI owns and stops on interruption. */
export interface ChildHandle {
  readonly pid: number | undefined;
  /** Resolves with the exit code once the child ends. */
  readonly exit: Promise<number>;
  stop(signal?: NodeJS.Signals): void;
}

export interface ChildOptions {
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}

const executable = (file: string): boolean => {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** Searches `node_modules/.bin` from `root` upwards, then PATH. */
export const resolveBinary = (root: string, name: string): string | undefined => {
  const candidates = process.platform === "win32" ? [`${name}.cmd`, `${name}.exe`, name] : [name];
  let directory = path.resolve(root);
  for (;;) {
    for (const candidate of candidates) {
      const file = path.join(directory, "node_modules", ".bin", candidate);
      if (executable(file)) return file;
    }
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }

  for (const entry of (process.env["PATH"] ?? "").split(path.delimiter)) {
    if (entry === "") continue;
    for (const candidate of candidates) {
      const file = path.join(entry, candidate);
      if (executable(file)) return file;
    }
  }
  return undefined;
};

/** Starts a long-running child with inherited stdio. */
export const startChild = (
  argv: ReadonlyArray<string>,
  options: ChildOptions,
): Effect.Effect<ChildHandle, CliError> => {
  const [command, ...args] = argv;
  if (command === undefined) {
    return Effect.fail(cliError("No command to run"));
  }

  return attempt(
    `Could not start ${command}`,
    () =>
      new Promise<ChildHandle>((resolve, reject) => {
        const child = spawn(command, [...args], {
          cwd: options.cwd,
          env: { ...process.env, ...options.env } as NodeJS.ProcessEnv,
          stdio: "inherit",
          ...(process.platform === "win32" ? { shell: true } : {}),
        });
        child.once("error", reject);
        child.once("spawn", () => {
          resolve({
            pid: child.pid,
            exit: new Promise<number>((done) => {
              child.once("exit", (code, signal) => done(code ?? (signal === null ? 1 : 0)));
            }),
            stop: (signal = "SIGTERM") => {
              if (child.exitCode !== null || child.signalCode !== null) return;
              try {
                child.kill(signal);
              } catch {
                // The child already went away between the check and the kill.
              }
            },
          });
        });
      }),
    "Run `arona doctor` to check the project, or reinstall its dependencies.",
  );
};

/** Runs a command to completion, stopping it if the CLI is interrupted. */
export const runForeground = (
  argv: ReadonlyArray<string>,
  options: ChildOptions,
): Effect.Effect<number, CliError> =>
  Effect.scoped(
    Effect.gen(function* () {
      const child = yield* Effect.acquireRelease(startChild(argv, options), (handle) =>
        Effect.sync(() => handle.stop()),
      );
      return yield* attempt(`Waiting for ${argv[0] ?? "the command"} failed`, () => child.exit);
    }),
  );

/** Runs a command and fails the CLI when it exits non-zero. */
export const runChecked = (
  argv: ReadonlyArray<string>,
  options: ChildOptions,
  description: string,
): Effect.Effect<void, CliError> =>
  runForeground(argv, options).pipe(
    Effect.flatMap((code) =>
      code === 0
        ? Effect.void
        : Effect.fail(
            cliError(
              `${description} exited with code ${code}`,
              new Error(`${argv.join(" ")} exited with ${code}`),
              `Run the command yourself to see the full log: ${argv.join(" ")}`,
            ),
          ),
    ),
  );
