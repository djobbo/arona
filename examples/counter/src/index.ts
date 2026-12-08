import { UiSchema } from "effect/ui";
import * as Discord from "@arona/platform-discord";
import { ActionRow, Button, Container, Intent, SlashCommand, Text } from "@arona/platform-discord";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Schema } from "effect";

const Clicked = UiSchema.TaggedEnum({ Clicked: {} });
const CounterProps = Schema.Struct({ start: Schema.optional(Schema.Int) });

const Counter = Discord.component({
  name: "Counter",
  props: CounterProps,
  model: Schema.Struct({ count: Schema.Finite }),
  message: Clicked,
}).make({
  init: ($) => ({ count: $.props.start ?? 0 }),
  update: {
    Clicked: ($) => $.evolve({ count: (count) => count + 1 }),
  },
  view: (h, model) =>
    Container(h, {
      children: [
        Text(h, `# Count: ${model.count}`),
        ActionRow(h, {
          children: [Button(h, { onClick: Clicked.Clicked(), children: ["+1"] })],
        }),
      ],
    }),
});

const counter = SlashCommand.make("counter", {
  description: "Increment a counter",
  options: {
    start: SlashCommand.integer({ description: "Starting count" }),
  },
  component: Counter,
});

const counterBot = Discord.bot({
  name: "counter",
  commands: [counter],
  intents: [Intent.Guilds],
});

const program = Effect.gen(function* () {
  const config = yield* Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    clientId: Config.String("DISCORD_APP_ID"),
    devGuildId: Config.option(Config.String("DISCORD_DEV_GUILD_ID")),
  });

  return yield* Discord.program(counterBot, {
    transport: Discord.transport.gateway({
      token: config.token,
      intents: [Intent.Guilds],
    }),
    runtime: Discord.runtime.node,
    clientId: config.clientId,
    devGuildId: config.devGuildId,
  });
});

NodeRuntime.runMain(program);
