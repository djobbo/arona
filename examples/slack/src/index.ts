import { Telemetry } from "@arona/core";
import {
  AronaSlackClient,
  renderMessage,
  runtime,
  SlackCommand,
  SlackWebClient,
} from "@arona/platform-slack";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Layer, Stream } from "effect";
import { App } from "./app";

const ping = SlackCommand.make(
  "ping",
  { description: "Check that the bot is awake" },
  ({ payload }) =>
    Effect.gen(function* () {
      const client = yield* SlackWebClient;
      const channel = payload.body.channel_id;
      if (channel === undefined) return;
      yield* client.chat.postMessage({ channel, blocks: [], text: ":wave: pong" });
    }),
);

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
        commands: [ping],
      }).pipe(Layer.provide(runtime.node)),
    ),
  );
});

const telemetry =
  process.env.NODE_ENV === "production"
    ? Telemetry.layerFromEnv
    : Telemetry.layer({ console: true });

NodeRuntime.runMain(program.pipe(Effect.provide(telemetry)));
