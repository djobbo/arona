import { MessageSessionStore, Telemetry } from "@arona/core";
import { DiscordGatewayClient, Intent } from "@arona/platform-discord";
import * as Postgres from "@arona/store-postgres";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Layer, Redacted, type Option } from "effect";
import { start as startHealthServer } from "./health";
import { ping } from "./ping";

const service = "arona-bot";

const runBot = (
  store: ReturnType<typeof Postgres.make>,
  options: {
    readonly token: Redacted.Redacted<string>;
    readonly clientId: string;
    readonly devGuildId: Option.Option<string>;
  },
) =>
  Effect.gen(function* () {
    const client = yield* DiscordGatewayClient;
    const user = yield* client.login;
    yield* Effect.logInfo(`Logged in as ${user.username}; sessions are resumable`);
    return yield* Effect.never;
  }).pipe(
    Effect.provide(
      DiscordGatewayClient.layer({
        token: options.token,
        clientId: options.clientId,
        devGuildId: options.devGuildId,
        intents: [Intent.Guilds],
        commands: [ping],
      }).pipe(Layer.provide(Layer.succeed(MessageSessionStore, store))),
    ),
  );

const program = Effect.gen(function* () {
  const config = yield* Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    clientId: Config.String("DISCORD_APP_ID"),
    devGuildId: Config.option(Config.String("DISCORD_DEV_GUILD_ID")),
    databaseUrl: Config.Redacted("DATABASE_URL"),
    port: Config.Number("PORT").pipe(Config.withDefault(8080)),
  });

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const client = yield* Postgres.open({ url: Redacted.value(config.databaseUrl) });
      yield* Postgres.migrate(client);
      yield* Postgres.ping(client);
      yield* Effect.logInfo("PostgreSQL session store is ready");

      yield* startHealthServer({
        port: config.port,
        service,
        check: Postgres.ping(client),
      });

      // Finalizers run in reverse order on SIGINT/SIGTERM: the bot closes its
      // gateway and message roots, then this flush runs, then the health
      // server and the pool release their resources.
      yield* Effect.addFinalizer(() =>
        Effect.logInfo("Shutting down; flushing telemetry").pipe(
          Effect.andThen(Telemetry.flush),
          Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.void }),
        ),
      );

      return yield* runBot(Postgres.make(client), config);
    }),
  );
});

NodeRuntime.runMain(program.pipe(Effect.provide(Telemetry.layerFromEnv)));
