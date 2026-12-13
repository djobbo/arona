import { Effect } from "effect";
import { Command, Flag } from "effect/cli";
import { close } from "../playground";
import { createPlayground } from "../server/vite";

const root = Flag.String("root").pipe(
  Flag.withDefault("."),
  Flag.withDescription("Project directory that contains the playground entry."),
);

const entry = Flag.String("entry").pipe(
  Flag.withDefault("playground.ts"),
  Flag.withDescription("Entry module, relative to --root."),
);

const port = Flag.Int("port").pipe(
  Flag.withDefault(5173),
  Flag.withDescription("Port for the playground server. Use 0 for an OS-assigned port."),
);

const serve = Command.make("arona-playground", { root, entry, port }, ({ root, entry, port }) =>
  Effect.gen(function* () {
    const playground = yield* createPlayground({ root, entry, port });
    yield* Effect.logInfo(`Arona playground: ${playground.url}`);
    yield* Effect.logInfo("Components mount against the Discord and Slack fakes; no token needed.");
    return yield* Effect.never.pipe(Effect.ensuring(close(playground)));
  }),
).pipe(Command.withDescription("Render Arona components for Discord and Slack in the browser."));

/** The `arona-playground` command. */
export const main: Effect.Effect<void, Error, Command.Environment> = Effect.suspend(() =>
  Command.runWith(serve, { version: "0.0.0-dev" })(process.argv.slice(2)),
);
