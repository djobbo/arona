import { Telemetry } from "@arona/core";
import { AronaSlackClient, renderMessage } from "@arona/slack";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Redacted } from "effect";
import { App } from "./app";

const program = Effect.gen(function* () {
  const config = yield* Config.all({
    token: Config.Redacted("SLACK_BOT_TOKEN"),
    appToken: Config.Redacted("SLACK_APP_TOKEN"),
    port: Config.Number("SLACK_PORT").pipe(Config.withDefault(3000)),
  });

  const client = new AronaSlackClient({
    token: Redacted.value(config.token),
    appToken: Redacted.value(config.appToken),
    socketMode: true,
    port: config.port,
  });

  client.message(/hi/i, ({ message }) =>
    renderMessage(message, App, {}).pipe(Effect.asVoid),
  );

  yield* client.start();
  return yield* Effect.never;
});

NodeRuntime.runMain(program.pipe(Effect.provide(Telemetry.layerFromEnv)));
