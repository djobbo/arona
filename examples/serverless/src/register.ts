import { DiscordRest, commandSummaries, reloadCommands } from "@arona/discord";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Option, Redacted } from "effect";
import { counter } from "./commands/counter.ts";

const program = Effect.gen(function* () {
  const config = yield* Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    clientId: Config.String("DISCORD_APP_ID"),
    devGuildId: Config.option(Config.String("DISCORD_DEV_GUILD_ID")),
  });

  yield* Effect.log(`Registering ${commandSummaries([counter]).join(", ")}`);
  yield* reloadCommands({
    clientId: config.clientId,
    ...(Option.isNone(config.devGuildId) ? {} : { devGuildId: config.devGuildId.value }),
    commands: [counter],
  }).pipe(Effect.provide(DiscordRest.layer({ token: Redacted.value(config.token) })));
});

NodeRuntime.runMain(program);
