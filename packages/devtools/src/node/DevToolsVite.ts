// traits-ignore-file effect-native-apis-only: Vite's plugin hooks are declared as `void | Promise<void>`; this adapter is the one boundary where Effect is projected back into that interface.
import { DevToolsServer } from "@effect/ui-devtools/node";
import { Cause, Effect, Fiber, Layer } from "effect";

/** Server options, mirrored from `DevToolsServer` in `@effect/ui-devtools/node`. */
export interface Options extends DevToolsServer.Options {}

/**
 * The parts of Vite's config the plugin reads, typed without importing `vite`
 * (mirroring `DevToolsVite` in `@effect/ui-devtools/node`).
 */
export interface ViteConfig {
  readonly build: {
    readonly watch?: unknown;
  };
}

/** The parts of a Vite plugin the plugin returns. */
export interface Plugin {
  readonly name: string;
  readonly configResolved: (config: ViteConfig) => void;
  readonly buildStart: () => void | Promise<void>;
  readonly closeWatcher: () => void | Promise<void>;
}

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Starts the DevTools server beside a watch build and points the bot process
 * at it through `ARONA_DEVTOOLS_URL`.
 *
 * Mirrors `DevToolsVite.plugin` from `@effect/ui-devtools/node`: the server
 * lives in a scoped fiber, stops with the watcher, and a port conflict warns
 * instead of failing the build.
 */
export const plugin = (options: Options = {}): Plugin => {
  let watching = false;
  let fiber: ReturnType<typeof Effect.runFork> | undefined;
  let ready: Promise<void> | undefined;
  let ownsServer = false;

  const start = (): Promise<void> => {
    const url = DevToolsServer.url(options);
    let settle: () => void = () => {};
    ready = new Promise<void>((resolve) => {
      settle = resolve;
    });

    fiber = Layer.build(DevToolsServer.layer(options)).pipe(
      Effect.andThen(
        Effect.sync(() => {
          process.env.ARONA_DEVTOOLS_URL = url;
          settle();
        }),
      ),
      Effect.andThen(Effect.logInfo(`Arona DevTools: ${url}`)),
      Effect.andThen(Effect.logInfo(`Arona DevTools MCP: ${url}/mcp`)),
      Effect.andThen(Effect.never),
      Effect.scoped,
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.andThen(
              Effect.sync(settle),
              Effect.logWarning(
                `Arona DevTools could not start on ${url}: ${reasonOf(Cause.squash(cause))}. Choose another port.`,
              ),
            ),
      ),
      Effect.runFork,
    );

    return ready;
  };

  return {
    name: "arona-devtools",
    configResolved(config) {
      watching = Boolean(config.build.watch);
    },
    buildStart() {
      if (!watching || fiber !== undefined) return;
      // `arona dev` owns the server and exports its URL before Vite starts.
      // Starting a second server on the same port would only warn, so the
      // plugin defers to the supervisor.
      if (process.env.ARONA_DEVTOOLS_URL !== undefined) return;
      ownsServer = true;
      return start();
    },
    closeWatcher() {
      const current = fiber;
      fiber = undefined;
      ready = undefined;
      if (ownsServer) delete process.env.ARONA_DEVTOOLS_URL;
      ownsServer = false;
      if (current === undefined) return;
      Effect.runFork(Fiber.interrupt(current));
    },
  };
};
