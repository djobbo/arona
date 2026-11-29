import { Telemetry } from "@arona/core";
import { DiscordGatewayClient, DiscordRest, Intent } from "@arona/discord";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Option, Redacted } from "effect";
import { rickAndMortySearch } from "./commands/rick-and-morty";

const program = Effect.gen(function* () {
  const config = yield* Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    clientId: Config.String("DISCORD_APP_ID"),
    devGuildId: Config.option(Config.String("DISCORD_DEV_GUILD_ID")),
  });

  return yield* Effect.gen(function* () {
    const client = yield* DiscordGatewayClient.make({
      token: Redacted.value(config.token),
      clientId: config.clientId,
      devGuildId: Option.getOrUndefined(config.devGuildId),
      intents: [Intent.Guilds],
      commands: [rickAndMortySearch],
    });

    const user = yield* client.login();
    yield* Effect.log(`🚀 Logged in as ${user.username}`);
    return yield* Effect.never;
  }).pipe(Effect.provide(DiscordRest.layer({ token: Redacted.value(config.token) })));
});

NodeRuntime.runMain(program.pipe(Effect.provide(Telemetry.layerFromEnv)));
