import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import {
  ActionRow,
  Button,
  Container,
  SlashCommand,
  Text,
  component,
} from "@arona/platform-discord";

const CounterMessage = UiSchema.TaggedEnum({
  ClickedIncrement: {},
  ClickedReset: {},
});

export const Counter = component({
  name: "Counter",
  model: Schema.Struct({ count: Schema.Finite }),
  message: CounterMessage,
}).make({
  init: () => ({ count: 0 }),
  update: {
    ClickedIncrement: ($) => $.evolve({ count: (count) => count + 1 }),
    ClickedReset: ($) => $.evolve({ count: 0 }),
  },
  view: (h, model) =>
    Container(h, {
      children: [
        Text(h, "Counter"),
        Text(h, "-# Counts up and down."),
        Text(h, `Count: \`${model.count}\``),
        ActionRow(h, {
          children: [
            Button(h, {
              style: "Primary",
              onClick: CounterMessage.ClickedIncrement(),
              children: ["+1"],
            }),
            Button(h, {
              style: "Secondary",
              onClick: CounterMessage.ClickedReset(),
              children: ["Reset"],
            }),
          ],
        }),
      ],
    }),
});

export const counter = SlashCommand.make("counter", {
  description: "Counting example command",
  component: Counter,
});
