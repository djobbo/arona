import { Telemetry } from "@arona/core";
import {
  AronaSlackClient,
  renderMessage,
  SlackClientError,
  SlackCommand,
} from "@arona/platform-slack";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Stream } from "effect";
import { App } from "./app";

const ping = SlackCommand.make(
  "ping",
  { description: "Check that the bot is awake" },
  ({ payload }) =>
    Effect.tryPromise({
      try: () => payload.respond({ text: ":wave: pong" }),
      catch: (cause) =>
        new SlackClientError({
          operation: "respond",
          message: "Slack command response failed",
          cause,
          code: "slack/respond",
          repair: "Check the command response URL and retry.",
        }),
    }),
);

const program = Effect.gen(function* () {
  const config = yield* Config.all({
    token: Config.Redacted("SLACK_BOT_TOKEN"),
    appToken: Config.Redacted("SLACK_APP_TOKEN"),
    port: Config.Number("SLACK_PORT").pipe(Config.withDefault(3000)),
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
      AronaSlackClient.layer({
        token: config.token,
        appToken: config.appToken,
        socketMode: true,
        port: config.port,
        commands: [ping],
      }),
    ),
  );
});

const telemetry =
  process.env.NODE_ENV === "production"
    ? Telemetry.layerFromEnv
    : Telemetry.layer({ console: true });

NodeRuntime.runMain(program.pipe(Effect.provide(telemetry)));
