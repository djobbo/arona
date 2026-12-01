import child from "node:child_process";
import path from "node:path";
import { build as viteBuild } from "vite";
import { Deferred, Duration, Effect, Exit, Queue, Ref, Schema, Scope, Semaphore } from "effect";
import { createAronaViteConfig } from "./config";

/** A CLI operation failed. */
export class CliError extends Schema.TaggedError<CliError, { readonly brand: unique symbol }>()(
  "CliError",
  {
    message: Schema.String,
    cause: Schema.Defect(),
  },
) {}

export interface DevOptions {
  /** Arguments forwarded to the bot process. */
  readonly argv?: ReadonlyArray<string>;
  /** Output directory. Defaults to `<cwd>/node_modules/.arona`. */
  readonly outDir?: string;
  /** Extra environment for the bot process, alongside the inherited one. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  /** Called after each rebuild, primarily for tests. */
  readonly onRestart?: (outputFile: string) => void;
}

/** A running development watcher. */
export interface DevHandle {
  readonly process: child.ChildProcess | null;
  /** Stops the bot process and closes the watcher. */
  readonly stop: Effect.Effect<void>;
  /** Resolves when the watcher closes. */
  readonly wait: Effect.Effect<void>;
}

const isWatcher = (value: unknown): value is { close(): Promise<void> } =>
  typeof value === "object" && value !== null && "close" in value;

const stopProcess = (process: child.ChildProcess | null): Effect.Effect<void> =>
  Effect.suspend(() => {
    if (process === null || process.exitCode !== null || process.signalCode !== null) {
      return Effect.void;
    }
    const exited = Effect.callback<void>((resume) => {
      const done = () => resume(Effect.void);
      process.once("exit", done);
      process.kill("SIGTERM");
      return Effect.sync(() => {
        process.removeListener("exit", done);
      });
    });
    return Effect.raceFirst(
      exited,
      Effect.sleep(Duration.millis(2_000)).pipe(
        Effect.andThen(
          Effect.sync(() => {
            process.kill("SIGKILL");
          }),
        ),
        Effect.andThen(exited),
      ),
    );
  });

/**
 * Starts the file watcher and keeps a bot process running against the latest
 * build. Effect UI owns rendering, so there is no framework hot reload to
 * preserve: a rebuild restarts the process.
 */
export const dev = (
  entry: string,
  { argv = [], outDir, env, onRestart }: DevOptions = {},
): Effect.Effect<DevHandle, CliError, Scope.Scope> =>
  Effect.gen(function* () {
    const outputDir = outDir ?? path.resolve(process.cwd(), "node_modules", ".arona");
    const outputFile = path.join(outputDir, "index.js");

    let botProcess: child.ChildProcess | null = null;
    let built = false;
    const gate = Semaphore.makeUnsafe(1);
    let generation = 0;
    const scope = yield* Scope.make();
    const closed = yield* Deferred.make<void>();
    const closedFlag = yield* Ref.make(false);
    const restarts = yield* Queue.unbounded<void>();

    const stop = () =>
      Effect.gen(function* () {
        const previous = botProcess;
        botProcess = null;
        yield* stopProcess(previous);
      });

    const restart = () =>
      gate.withPermits(1)(
        Effect.gen(function* () {
          const current = ++generation;
          if (current !== generation) return;
          yield* stop();
          if (current !== generation) return;
          botProcess = child.fork(outputFile, [...argv], {
            env: { ...process.env, ...env, NODE_ENV: "development" },
            stdio: "inherit",
          });
          onRestart?.(outputFile);
        }),
      );

    yield* Effect.forkIn(scope)(
      Effect.forever(
        Effect.gen(function* () {
          yield* Queue.take(restarts);
          built = true;
          yield* restart();
        }),
      ),
    );

    const config = createAronaViteConfig({
      entry,
      mode: "development",
      outDir: outputDir,
      watch: true,
    });
    config.plugins = [
      {
        name: "arona-restart-bot",
        closeBundle() {
          Queue.offerUnsafe(restarts, void 0);
        },
      },
    ];

    const watcher = yield* Effect.tryPromise({
      try: () => viteBuild(config),
      catch: (cause) =>
        new CliError({
          message: "Could not start the development watcher",
          cause,
        }),
    }).pipe(
      Effect.tapError(() =>
        Effect.all([Queue.shutdown(restarts), Scope.close(scope, Exit.void), stop()], {
          discard: true,
        }),
      ),
    );

    const stopAll = Effect.gen(function* () {
      const already = yield* Ref.getAndSet(closedFlag, true);
      if (already) return;
      yield* Queue.shutdown(restarts);
      yield* Scope.close(scope, Exit.void);
      yield* stop();
      if (isWatcher(watcher)) {
        yield* Effect.tryPromise({
          try: () => watcher.close(),
          catch: (cause) =>
            new CliError({
              message: "Could not close the development watcher",
              cause,
            }),
        }).pipe(Effect.ignoreCause);
      }
      yield* Deferred.succeed(closed, void 0);
    });
    yield* Effect.addFinalizer(() => stopAll);

    if (!built) {
      yield* Effect.logInfo("⚙️ Watching for changes...");
    }

    return {
      get process() {
        return botProcess;
      },
      stop: stopAll,
      wait: Deferred.await(closed),
    } satisfies DevHandle;
  });
