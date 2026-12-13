// traits-ignore-file effect-native-apis-only: Vite exposes its server lifecycle as Promises and its SSR module namespace as an untyped record; this file is the one adapter that projects them into Effect.
import { Effect, Ref } from "effect";
import { resolve } from "node:path";
import type { PluginOption, ViteDevServer } from "vite";
import { createServer } from "vite";
import { makeEngine, type EngineShape } from "../engine";
import { PlaygroundErrorCode, playgroundError, type PlaygroundError } from "../errors";
import type { Playground } from "../playground";
import { definitionFromModule } from "./entry";
import { createApiBridge } from "./middleware";

/** Where the playground finds components and the entry module. */
export interface PlaygroundOptions {
  /** Project directory the entry resolves from. Defaults to the process cwd. */
  readonly root?: string | undefined;
  /** Entry module, relative to `root`. Defaults to `playground.ts`. */
  readonly entry?: string | undefined;
  /** Port to listen on. Defaults to 5173; `0` asks the OS for a free port. */
  readonly port?: number | undefined;
  /** Interface to bind. Defaults to loopback. */
  readonly host?: string | undefined;
  /** Extra Vite plugins, for aliases or project-specific transforms. */
  readonly plugins?: ReadonlyArray<PluginOption> | undefined;
  /** Module aliases, handy for pointing at workspace sources. */
  readonly alias?: Readonly<Record<string, string>> | undefined;
}

const uiDirectory = (): string => {
  const here = import.meta.dirname;
  return `${here}/${here.endsWith("/dist") ? ".." : "../.."}/ui`;
};

const startVite = (
  options: PlaygroundOptions,
  plugin: ReturnType<typeof createApiBridge>["plugin"],
) => {
  const uiRoot = uiDirectory();
  return Effect.tryPromise({
    try: () =>
      createServer({
        root: uiRoot,
        configFile: false,
        envDir: false,
        appType: "spa",
        clearScreen: false,
        logLevel: "warn",
        server: {
          host: options.host ?? "127.0.0.1",
        },
        resolve: options.alias === undefined ? {} : { alias: options.alias },
        plugins: [...(options.plugins ?? []), plugin],
      }),
    catch: (cause) =>
      playgroundError("serve", "Vite could not start the playground", cause, {
        code: PlaygroundErrorCode.server,
        repair: "Check the project root, the port and any extra Vite plugins.",
      }),
  });
};

const entryPath = (options: PlaygroundOptions): string =>
  resolve(options.root ?? process.cwd(), options.entry ?? "playground.ts");

const loadEngine = (
  server: ViteDevServer,
  options: PlaygroundOptions,
): Effect.Effect<EngineShape, PlaygroundError> =>
  Effect.gen(function* () {
    const loaded = yield* Effect.tryPromise({
      try: () => server.ssrLoadModule(entryPath(options)),
      catch: (cause) =>
        playgroundError("load", "Vite could not load the playground entry", cause, {
          code: PlaygroundErrorCode.entry,
          repair: "Check the entry path and the imports it uses.",
        }),
    });
    const definition = yield* definitionFromModule(loaded);
    return yield* makeEngine(definition);
  });

const listen = (
  server: ViteDevServer,
  options: PlaygroundOptions,
): Effect.Effect<string, PlaygroundError> =>
  Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: () => server.listen(options.port ?? 5173),
      catch: (cause) =>
        playgroundError("serve", "Vite could not listen on the playground port", cause, {
          code: PlaygroundErrorCode.server,
          repair: "Pass a different port, or 0 for an OS-assigned one.",
        }),
    });
    const address = server.httpServer?.address();
    const host =
      options.host === undefined || options.host === "0.0.0.0" || options.host === "::"
        ? "127.0.0.1"
        : options.host;
    return typeof address === "object" && address !== null
      ? `http://${host}:${address.port}`
      : `http://${host}:${options.port ?? 5173}`;
  });

const stopVite = (server: ViteDevServer): Effect.Effect<void> =>
  Effect.tryPromise({
    try: () => server.close(),
    catch: (cause) =>
      playgroundError("serve", "The playground server did not stop cleanly", cause, {
        code: PlaygroundErrorCode.server,
      }),
  }).pipe(Effect.ignore);

/**
 * Starts a playground for the entry module at `root`.
 *
 * The returned handle owns a Vite server that serves the browser UI and the
 * `/api` routes. Components mount against the platform fakes, so no Discord or
 * Slack token is needed.
 */
export const createPlayground = (
  options: PlaygroundOptions = {},
): Effect.Effect<Playground, PlaygroundError> =>
  Effect.gen(function* () {
    const bridge = createApiBridge();
    const server = yield* startVite(options, bridge.plugin);

    const started = yield* Effect.gen(function* () {
      const engine = yield* loadEngine(server, options);
      bridge.setEngine(engine);
      yield* bridge.ready;
      const url = yield* listen(server, options);
      return { engine, url };
    }).pipe(
      Effect.onError(() => Effect.all([bridge.dispose, stopVite(server)], { discard: true })),
    );

    const closed = yield* Ref.make(false);
    const close: Effect.Effect<void> = Effect.gen(function* () {
      const already = yield* Ref.getAndSet(closed, true);
      if (already) return;
      yield* started.engine.release;
      yield* bridge.dispose;
      yield* stopVite(server);
    });

    return {
      url: started.url,
      title: started.engine.title,
      engine: started.engine,
      close,
    } satisfies Playground;
  });
