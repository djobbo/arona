import { CliError, run } from "@arona/core/cli";
import { DevToolsServer } from "@effect/ui-devtools/node";
import { Effect, Layer } from "effect";
import { Argument, Command, Flag } from "effect/cli";

const port = Flag.Int("port").pipe(
  Flag.withDefault(4774),
  Flag.withDescription("Port for the DevTools server."),
);

const server = Flag.String("server").pipe(
  Flag.withDefault("http://127.0.0.1:4774"),
  Flag.withDescription("The DevTools server the terminal view follows."),
);

const size = Flag.Int("size").pipe(
  Flag.withDefault(1_000),
  Flag.withDescription("How many entries the terminal view keeps per session."),
);

const entry = Argument.String("entry").pipe(
  Argument.withDescription("Entry point file for the bot."),
);

const dev = Command.make("dev", { entry, port }, ({ entry, port }) =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* Layer.build(DevToolsServer.layer({ port, dispatch: true }));
      yield* Effect.logInfo("Arona DevTools: " + DevToolsServer.url({ port }));
      yield* run(["dev", entry], {
        env: { ARONA_DEVTOOLS_URL: DevToolsServer.url({ port }) },
      });
    }),
  ),
).pipe(Command.withDescription("Run the bot with the DevTools server and env set."));

const serve = Command.make("serve", { port }, ({ port }) =>
  Layer.build(DevToolsServer.layer({ port, dispatch: true })).pipe(
    Effect.andThen(Effect.logInfo("Arona DevTools: " + DevToolsServer.url({ port }))),
    Effect.andThen(Effect.logInfo("Arona DevTools MCP: " + DevToolsServer.url({ port }) + "/mcp")),
    Effect.andThen(Effect.never),
    Effect.scoped,
  ),
).pipe(Command.withDescription("Run the DevTools server."));

const tui = Command.make("tui", { server, size }, ({ server, size }) =>
  Effect.flatMap(
    Effect.tryPromise({
      try: () => import("../tui/index.ts"),
      catch: (cause) =>
        new CliError({
          message: "Could not load the terminal view",
          cause,
        }),
    }),
    ({ runTui }) => runTui({ server, size }),
  ),
).pipe(Command.withDescription("Inspect a running bot in the terminal."));

/** The `arona-devtools` command. */
export const main: Effect.Effect<void, Error, Command.Environment> = Effect.suspend(() =>
  Command.runWith(
    Command.make("arona-devtools").pipe(
      Command.withDescription("Inspect an Arona bot in development."),
      Command.withSubcommands([dev, serve, tui]),
    ),
    { version: "0.0.0-dev" },
  )(process.argv.slice(2)),
);
