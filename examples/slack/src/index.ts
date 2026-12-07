import { Telemetry } from "@arona/core";
import { AronaSlackClient, renderMessage } from "@arona/adapter-slack";
import { NodeRuntime, NodeSocket } from "@effect/platform-node";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { Config, Effect, Layer, Stream } from "effect";
import { App } from "./app";

const program = Effect.gen(function* () {
  const config = yield* Config.all({
    token: Config.Redacted("SLACK_BOT_TOKEN"),
    appToken: Config.Redacted("SLACK_APP_TOKEN"),
  });

  return yield* Effect.gen(function* () {
    const client = yield* AronaSlackClient;

    yield* Effect.forkChild(
      client.messages.pipe(
        Stream.filter((message) => "text" in message && /hi/i.test(message.text ?? "")),
        Stream.runForEach((message) => renderMessage(message, App, {}).pipe(Effect.asVoid)),
      ),
    );

    yield* client.start;
    return yield* Effect.never;
  }).pipe(
    Effect.provide(
      AronaSlackClient.layerSocketMode({
        token: config.token,
        appToken: config.appToken,
      }).pipe(
        Layer.provide(FetchHttpClient.layer),
        Layer.provide(NodeSocket.layerWebSocketConstructor),
      ),
    ),
  );
});

const telemetry =
  process.env.NODE_ENV === "production"
    ? Telemetry.layerFromEnv
    : Telemetry.layer({ console: true });

NodeRuntime.runMain(program.pipe(Effect.provide(telemetry)));
