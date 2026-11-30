import { Telemetry } from "@arona/core";
import { DiscordGatewayClient, Events, Intent, renderMessage } from "@arona/discord";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Option, Redacted } from "effect";
import { App } from "./app";

const program = Effect.gen(function* () {
  const config = yield* Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    clientId: Config.String("DISCORD_APP_ID"),
    devGuildId: Config.option(Config.String("DISCORD_DEV_GUILD_ID")),
  });

  return yield* Effect.gen(function* () {
    const client = yield* DiscordGatewayClient;

    client.on(Events.MessageCreate, (message) =>
      message.author.bot
        ? Effect.void
        : renderMessage(message, App, { message }).pipe(Effect.asVoid),
    );

    const user = yield* client.login;
    yield* Effect.log(`🚀 Logged in as ${user.username}`);
    return yield* Effect.never;
  }).pipe(
    Effect.provide(
      DiscordGatewayClient.layer({
        token: Redacted.value(config.token),
        clientId: config.clientId,
        devGuildId: Option.getOrUndefined(config.devGuildId),
        intents: [Intent.Guilds, Intent.GuildMessages, Intent.MessageContent],
      }),
    ),
  );
});

NodeRuntime.runMain(program.pipe(Effect.provide(Telemetry.layerFromEnv)));
