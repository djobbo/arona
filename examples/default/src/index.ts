import { Telemetry } from "@arona/core";
import { layerFromEnv } from "@arona/devtools";
import { Intent, bot, program, runtime, transport } from "@arona/platform-discord";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Layer } from "effect";
import { counter } from "./counter";

const defaultBot = bot({
  name: "default",
  commands: [counter],
  intents: [Intent.Guilds],
});

const app = Effect.gen(function* () {
  const config = yield* Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    clientId: Config.String("DISCORD_APP_ID"),
    devGuildId: Config.option(Config.String("DISCORD_DEV_GUILD_ID")),
  });

  return yield* program(defaultBot, {
    transport: transport.gateway({
      token: config.token,
      intents: [Intent.Guilds],
    }),
    runtime: runtime.node,
    clientId: config.clientId,
    devGuildId: config.devGuildId,
  });
});

const telemetry =
  process.env.NODE_ENV === "production"
    ? Telemetry.layerFromEnv
    : Telemetry.layer({ console: true });

NodeRuntime.runMain(app.pipe(Effect.provide(Layer.merge(telemetry, layerFromEnv()))));
