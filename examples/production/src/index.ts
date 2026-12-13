import { MessageSessionStore, Telemetry } from "@arona/core";
import { Intent, bot, program, runtime, transport } from "@arona/platform-discord";
import * as PostgresStore from "@arona/store-postgres";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Layer, Redacted } from "effect";
import { layer as healthLayer } from "./health.ts";
import { ping } from "./ping.ts";

const service = "arona-bot";

const pingBot = bot({
  name: service,
  commands: [ping],
  intents: [Intent.Guilds],
});

const app = Effect.gen(function* () {
  const config = yield* Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    clientId: Config.String("DISCORD_APP_ID"),
    devGuildId: Config.option(Config.String("DISCORD_DEV_GUILD_ID")),
    databaseUrl: Config.Redacted("DATABASE_URL"),
    port: Config.Number("PORT").pipe(Config.withDefault(8080)),
  });

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const client = yield* PostgresStore.open({
        url: Redacted.value(config.databaseUrl),
      });
      yield* PostgresStore.migrate(client);
      yield* PostgresStore.ping(client);
      yield* Effect.logInfo("PostgreSQL session store is ready");

      // Building the layer starts the server. A bind failure fails startup
      // instead of leaving a silently dead forked fiber.
      yield* Layer.build(
        healthLayer({
          port: config.port,
          service,
          check: PostgresStore.ping(client),
        }),
      );

      // Finalizers run in reverse order on SIGINT/SIGTERM: flush telemetry,
      // stop the health server, then close the pool.
      yield* Effect.addFinalizer(() =>
        Effect.logInfo("Shutting down; flushing telemetry").pipe(
          Effect.andThen(Telemetry.flush),
          Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.void }),
        ),
      );

      return yield* program(pingBot, {
        transport: transport.gateway({
          token: config.token,
          intents: [Intent.Guilds],
        }),
        runtime: runtime.node,
        clientId: config.clientId,
        devGuildId: config.devGuildId,
        store: Layer.succeed(MessageSessionStore, PostgresStore.make(client)),
      });
    }),
  );
});

NodeRuntime.runMain(app.pipe(Effect.provide(Telemetry.layerFromEnv)));
