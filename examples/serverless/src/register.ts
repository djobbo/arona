import { DiscordRest, commandSummaries, reloadCommands } from "@arona/platform-discord";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect } from "effect";
import { counter } from "./counter.ts";

const program = Effect.gen(function* () {
  const config = yield* Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    clientId: Config.String("DISCORD_APP_ID"),
    devGuildId: Config.option(Config.String("DISCORD_DEV_GUILD_ID")),
  });

  yield* Effect.log(`Registering ${commandSummaries([counter]).join(", ")}`);
  yield* reloadCommands({
    clientId: config.clientId,
    devGuildId: config.devGuildId,
    commands: [counter],
  }).pipe(Effect.provide(DiscordRest.layerFetch({ token: config.token })));
});

NodeRuntime.runMain(program);
