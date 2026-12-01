import { DevToolsServer } from "@effect/ui-devtools/node";
import { Effect, Layer } from "effect";
import { Command, Flag } from "effect/cli";
import { runTui } from "../tui/index.ts";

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

const serve = Command.make("serve", { port }, ({ port }) =>
  Layer.build(DevToolsServer.layer({ port })).pipe(
    Effect.andThen(Effect.logInfo("Arona DevTools: " + DevToolsServer.url({ port }))),
    Effect.andThen(Effect.logInfo("Arona DevTools MCP: " + DevToolsServer.url({ port }) + "/mcp")),
    Effect.andThen(Effect.never),
    Effect.scoped,
  ),
).pipe(Command.withDescription("Run the DevTools server."));

const tui = Command.make("tui", { server, size }, ({ server, size }) =>
  runTui({ server, size }),
).pipe(Command.withDescription("Inspect a running bot in the terminal."));

/** The `arona-devtools` command. */
export const main = Command.runWith(
  Command.make("arona-devtools").pipe(
    Command.withDescription("Inspect an Arona bot in development."),
    Command.withSubcommands([serve, tui]),
  ),
  { version: "0.0.0-dev" },
)(process.argv.slice(2));
