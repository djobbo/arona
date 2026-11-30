import { Telemetry } from "@arona/core";
import { DiscordGatewayClient, Intent } from "@arona/platform-discord";
import { migrateSqlite, openSqlite, sqliteSessionStore } from "@arona/store-sqlite";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Option } from "effect";
import { search } from "./commands/search";

const program = Effect.gen(function* () {
  const config = yield* Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    clientId: Config.String("DISCORD_APP_ID"),
    devGuildId: Config.option(Config.String("DISCORD_DEV_GUILD_ID")),
    database: Config.String("ARONA_SQLITE_PATH").pipe(Config.withDefault(".arona/sessions.sqlite")),
  });

  const db = yield* Effect.acquireRelease(
    Effect.sync(() => openSqlite(config.database)),
    (database) => Effect.sync(() => database.close()),
  );
  yield* migrateSqlite(db);

  return yield* Effect.gen(function* () {
    const client = yield* DiscordGatewayClient;

    const user = yield* client.login;
    yield* Effect.log(`🚀 Logged in as ${user.username}`);
    return yield* Effect.never;
  }).pipe(
    Effect.provide(
      DiscordGatewayClient.layer({
        token: config.token,
        clientId: config.clientId,
        devGuildId: config.devGuildId,
        build: Option.none(),
        intents: [Intent.Guilds],
        commands: [search],
        sessions: sqliteSessionStore(db),
      }),
    ),
  );
});

const telemetry =
  process.env.NODE_ENV === "production"
    ? Telemetry.layerFromEnv
    : Telemetry.layer({ console: true });

NodeRuntime.runMain(program.pipe(Effect.scoped, Effect.provide(telemetry)));
