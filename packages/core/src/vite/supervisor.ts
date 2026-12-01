import child from "node:child_process";
import { Duration, Effect, Fiber, Queue } from "effect";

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
  readonly process: child.ChildProcess | null;
}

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

const SIGNALS: ReadonlyArray<NodeJS.Signals> = ["SIGINT", "SIGTERM"];

/** Exits the bot when the watcher process disappears. */
const ORPHAN_WATCHDOG = new URL(
  import.meta.url.endsWith(".ts") ? "./orphan.ts" : "./orphan.js",
  import.meta.url,
).href;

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
  let botProcess: child.ChildProcess | null = null;
  let stopped = false;
  const restarts = Effect.runSync(Queue.unbounded<void>());

  const killBot = () => {
    if (botProcess !== null && botProcess.exitCode === null && botProcess.signalCode === null) {
      botProcess.kill("SIGKILL");
    }
  };

  // Vite closes its watcher on a signal, but the bot is a separate process and
  // would otherwise survive the watcher. Re-raise the signal after cleanup so
  // the default termination still applies.
  const signals = new Map<NodeJS.Signals, () => void>();
  const cleanupSignal = () => {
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

  const restart = Effect.gen(function* () {
    yield* stopProcess(botProcess);
    botProcess = child.fork(outputFile, [...argv], {
      env: { ...process.env, ...env },
      execArgv: ["--import", ORPHAN_WATCHDOG],
      stdio: ["inherit", "inherit", "inherit", "ipc"],
    });
    onRestart?.(outputFile);
  });

  const fiber = Effect.runFork(Effect.forever(Queue.take(restarts).pipe(Effect.andThen(restart))));

  const stop = Effect.gen(function* () {
    if (stopped) return;
    stopped = true;
    cleanupSignal();
    yield* Fiber.interrupt(fiber);
    yield* Queue.shutdown(restarts);
    yield* stopProcess(botProcess);
    botProcess = null;
  });

  return {
    restart: () => {
      Queue.offerUnsafe(restarts, void 0);
    },
    stop,
    get process() {
      return botProcess;
    },
  };
};
