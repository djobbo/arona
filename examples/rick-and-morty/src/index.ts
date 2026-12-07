import { Telemetry } from "@arona/core";
import { layerFromEnv } from "@arona/devtools";
import { Intent, bot, program, runtime, transport } from "@arona/platform-discord";
import * as SqliteStore from "@arona/store-sqlite";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Layer } from "effect";
import { search } from "./commands/search";

const rickAndMortyBot = bot({
  name: "rick-and-morty",
  commands: [search],
  intents: [Intent.Guilds],
});

const app = Effect.gen(function* () {
  const config = yield* Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    clientId: Config.String("DISCORD_APP_ID"),
    devGuildId: Config.option(Config.String("DISCORD_DEV_GUILD_ID")),
    database: Config.String("ARONA_SQLITE_PATH").pipe(Config.withDefault(".arona/sessions.sqlite")),
  });

  return yield* program(rickAndMortyBot, {
    transport: transport.gateway({
      token: config.token,
      intents: [Intent.Guilds],
    }),
    runtime: runtime.node,
    store: SqliteStore.layer({ filename: config.database }),
    clientId: config.clientId,
    devGuildId: config.devGuildId,
  });
});

const telemetry =
  process.env.NODE_ENV === "production"
    ? Telemetry.layerFromEnv
    : Telemetry.layer({ console: true });

NodeRuntime.runMain(
  app.pipe(Effect.scoped, Effect.provide(Layer.merge(telemetry, layerFromEnv()))),
);
