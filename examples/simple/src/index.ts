import { Telemetry } from "@arona/core";
import {
  DiscordGatewayClient,
  DiscordGatewayEvent,
  Intent,
  renderMessage,
} from "@arona/adapter-discord";
import { NodeRuntime, NodeSocket } from "@effect/platform-node";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { Config, Effect, Option, Stream, Layer } from "effect";
import { App } from "./app";

const program = Effect.gen(function* () {
  const config = yield* Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    clientId: Config.String("DISCORD_APP_ID"),
    devGuildId: Config.option(Config.String("DISCORD_DEV_GUILD_ID")),
  });

  return yield* Effect.gen(function* () {
    const client = yield* DiscordGatewayClient;

    yield* Effect.forkChild(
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
    );

    yield* client.start;
    const user = Option.getOrThrow(client.user);
    yield* Effect.log(`🚀 Logged in as ${user.username}`);
    return yield* Effect.never;
  }).pipe(
    Effect.provide(
      DiscordGatewayClient.layerEphemeral({
        token: config.token,
        clientId: config.clientId,
        devGuildId: config.devGuildId,
        intents: [Intent.Guilds, Intent.GuildMessages, Intent.MessageContent],
      }).pipe(
        Layer.provide(Layer.merge(NodeSocket.layerWebSocketConstructor, FetchHttpClient.layer)),
      ),
    ),
  );
});

const telemetry =
  process.env.NODE_ENV === "production"
    ? Telemetry.layerFromEnv
    : Telemetry.layer({ console: true });

NodeRuntime.runMain(program.pipe(Effect.provide(telemetry)));
