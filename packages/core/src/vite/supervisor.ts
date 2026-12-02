import { NodeChildProcessSpawner, NodeFileSystem, NodePath } from "@effect/platform-node";
import { Duration, Effect, Exit, Fiber, Layer, ManagedRuntime, Queue, Scope } from "effect";
import { ChildProcess, type ChildProcessSpawner } from "effect/process";

export interface BotSupervisorOptions {
  /** Absolute path to the built bot entry. */
  readonly outputFile: string;
  /** Arguments forwarded to the bot process. */
  readonly argv?: ReadonlyArray<string> | undefined;
  /** Extra environment for the bot process. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  /** Called after each restart, primarily for tests. */
  readonly onRestart?: ((outputFile: string) => void) | undefined;
}

/** A running bot process that restarts on demand. */
export interface BotSupervisor {
  /** Queues a restart against the latest build. */
  restart(): void;
  /** Stops the process and the restart loop. */
  readonly stop: Effect.Effect<void>;
  /** The live child process, or `null` while it is stopped. */
  readonly process: ChildProcessSpawner.ChildProcessHandle | null;
}

type Handle = ChildProcessSpawner.ChildProcessHandle;

interface CurrentProcess {
  readonly handle: Handle;
  readonly scope: Scope.Closeable;
}

const stopProcess = (handle: Handle): Effect.Effect<void> =>
  handle
    .kill({ killSignal: "SIGTERM", forceKillAfter: Duration.seconds(2) })
    .pipe(Effect.andThen(handle.exitCode), Effect.ignore);

const SIGNALS: ReadonlyArray<NodeJS.Signals> = ["SIGINT", "SIGTERM"];

/** Exits the bot when the watcher process disappears. */
const ORPHAN_WATCHDOG = new URL(
  import.meta.url.endsWith(".ts") ? "./orphan.ts" : "./orphan.js",
  import.meta.url,
).href;

const spawnerLayer = NodeChildProcessSpawner.layer.pipe(
  Layer.provide(NodeFileSystem.layer),
  Layer.provide(NodePath.layer),
);

/**
 * Keeps a bot process running against the latest build.
 *
 * Effect UI owns rendering, so there is no framework hot reload to preserve:
 * a rebuild restarts the process for a clean scope and connection state.
 */
export const createBotSupervisor = ({
  outputFile,
  argv = [],
  env,
  onRestart,
}: BotSupervisorOptions): BotSupervisor => {
  const runtime = ManagedRuntime.make(spawnerLayer);
  const restarts = Effect.runSync(Queue.unbounded<void>());
  let current: CurrentProcess | null = null;
  let stopped = false;

  const killBot = (): void => {
    const found = current;
    if (found === null) return;
    try {
      process.kill(found.handle.pid, "SIGKILL");
    } catch {
      // The child already stopped; there is nothing left to signal.
    }
  };

  // Vite closes its watcher on a signal, but the bot is a separate process and
  // would otherwise survive the watcher. Re-raise the signal after cleanup so
  // the default termination still applies.
  const signals = new Map<NodeJS.Signals, () => void>();
  const cleanupSignal = (): void => {
    process.removeListener("exit", killBot);
    for (const [signal, listener] of signals) {
      process.removeListener(signal, listener);
    }
  };
  for (const signal of SIGNALS) {
    const listener = () => {
      killBot();
      cleanupSignal();
      process.kill(process.pid, signal);
    };
    signals.set(signal, listener);
    process.on(signal, listener);
  }
  process.on("exit", killBot);

  const stopCurrent = (): Effect.Effect<void> =>
    Effect.suspend(() => {
      const found = current;
      if (found === null) return Effect.void;
      current = null;
      return stopProcess(found.handle).pipe(
        Effect.andThen(Scope.close(found.scope, Exit.void)),
        Effect.ignore,
      );
    });

  const restart = Effect.gen(function* () {
    yield* stopCurrent();
    const scope = yield* Scope.make();
    const handle = yield* ChildProcess.make(
      process.execPath,
      ["--import", ORPHAN_WATCHDOG, outputFile, ...argv],
      {
        ...(env === undefined ? {} : { env: { ...env } }),
        extendEnv: true,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      },
    ).pipe(
      Effect.provideService(Scope.Scope, scope),
      Effect.onError(() => Scope.close(scope, Exit.void)),
    );
    current = { handle, scope };
    onRestart?.(outputFile);
  });

  const fiber = runtime.runFork(
    Effect.forever(
      Queue.take(restarts).pipe(
        Effect.andThen(restart),
        Effect.catchCause((cause) => Effect.logError("Bot supervisor restart failed", cause)),
      ),
    ),
  );

  const stop = Effect.gen(function* () {
    if (stopped) return;
    stopped = true;
    cleanupSignal();
    yield* Fiber.interrupt(fiber);
    yield* Queue.shutdown(restarts);
    yield* stopCurrent();
    yield* runtime.disposeEffect;
  });

  return {
    restart: () => {
      Queue.offerUnsafe(restarts, void 0);
    },
    stop,
    get process() {
      return current?.handle ?? null;
    },
  };
};
