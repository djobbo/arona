import { DevToolsServer } from "@effect/ui-devtools/node";
import { Effect, Layer } from "effect";
import { Command, Flag } from "effect/cli";

const port = Flag.Int("port").pipe(
  Flag.withDefault(4774),
  Flag.withDescription("Port for the DevTools server."),
);

const serve = Command.make("serve", { port }, ({ port }) =>
  Layer.build(DevToolsServer.layer({ port, dispatch: true })).pipe(
    Effect.andThen(Effect.logInfo("Arona DevTools: " + DevToolsServer.url({ port }))),
    Effect.andThen(Effect.logInfo("Arona DevTools MCP: " + DevToolsServer.url({ port }) + "/mcp")),
    Effect.andThen(Effect.never),
    Effect.scoped,
  ),
).pipe(Command.withDescription("Run the DevTools server."));

/** The `arona-devtools` command. */
export const main: Effect.Effect<void, Error, Command.Environment> = Effect.suspend(() =>
  Command.runWith(
    Command.make("arona-devtools").pipe(
      Command.withDescription("Inspect an Arona bot in development."),
      Command.withSubcommands([serve]),
    ),
    { version: "0.0.0-dev" },
  )(process.argv.slice(2)),
);
