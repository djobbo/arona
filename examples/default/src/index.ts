import { Telemetry } from "@arona/core";
import { layerFromEnv } from "@arona/devtools";
import { DiscordGatewayClient, Intent } from "@arona/platform-discord";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Layer } from "effect";
import { counter } from "./counter";

const program = Effect.gen(function* () {
  const config = yield* Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    clientId: Config.String("DISCORD_APP_ID"),
    devGuildId: Config.option(Config.String("DISCORD_DEV_GUILD_ID")),
  });

  return yield* Effect.gen(function* () {
    const client = yield* DiscordGatewayClient;

    const user = yield* client.login;
    yield* Effect.log(`🚀 Logged in as ${user.username}`);
    return yield* Effect.never;
  }).pipe(
    Effect.provide(
      DiscordGatewayClient.layerEphemeral({
        token: config.token,
        clientId: config.clientId,
        devGuildId: config.devGuildId,
        intents: [Intent.Guilds],
        commands: [counter],
      }),
    ),
  );
});

const telemetry =
  process.env.NODE_ENV === "production"
    ? Telemetry.layerFromEnv
    : Telemetry.layer({ console: true });

NodeRuntime.runMain(program.pipe(Effect.provide(Layer.merge(telemetry, layerFromEnv()))));
