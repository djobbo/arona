import { Telemetry } from "@arona/core";
import {
  DiscordGatewayEvent,
  Intent,
  bot,
  program,
  renderMessage,
  runtime,
  transport,
} from "@arona/platform-discord";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Stream } from "effect";
import { App } from "./app";

const simpleBot = bot({
  name: "simple",
  commands: [],
  intents: [Intent.Guilds, Intent.GuildMessages, Intent.MessageContent],
});

const app = Effect.gen(function* () {
  const config = yield* Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    clientId: Config.String("DISCORD_APP_ID"),
    devGuildId: Config.option(Config.String("DISCORD_DEV_GUILD_ID")),
  });

  return yield* program(simpleBot, {
    transport: transport.gateway({
      token: config.token,
      intents: simpleBot.intents,
    }),
    runtime: runtime.node,
    clientId: config.clientId,
    devGuildId: config.devGuildId,
    setup: (client) =>
      Effect.forkChild(
        Stream.runForEach(
          client.events,
          DiscordGatewayEvent.$match({
            MessageCreate: ({ message }) =>
              message.author.bot
                ? Effect.void
                : renderMessage(message, App, { message }).pipe(Effect.asVoid),
            Ready: () => Effect.void,
            InteractionCreate: () => Effect.void,
            Dispatch: () => Effect.void,
          }),
        ),
      ).pipe(Effect.asVoid),
  });
});

const telemetry =
  process.env.NODE_ENV === "production"
    ? Telemetry.layerFromEnv
    : Telemetry.layer({ console: true });

NodeRuntime.runMain(app.pipe(Effect.provide(telemetry)));
