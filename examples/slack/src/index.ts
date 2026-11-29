import { Telemetry } from "@arona/core";
import { Config, Effect, Redacted } from "effect";
import { AronaSlackClient, renderMessage } from "@arona/slack";
import { App } from "./app";

const config = Effect.runSync(
  Config.all({
    token: Config.Redacted("SLACK_BOT_TOKEN"),
    appToken: Config.Redacted("SLACK_APP_TOKEN"),
    port: Config.Number("SLACK_PORT").pipe(Config.withDefault(3000)),
    nodeEnv: Config.String("NODE_ENV").pipe(Config.withDefault("development")),
  }),
);

if (config.nodeEnv !== "production") {
  Telemetry.install(Telemetry.create({ console: true }));
}

const client = new AronaSlackClient({
  token: Redacted.value(config.token),
  appToken: Redacted.value(config.appToken),
  socketMode: true,
  port: config.port,
});

client.message(/hi/i, async ({ message }) => {
  await renderMessage(message, App, {});
});

await client.start();
