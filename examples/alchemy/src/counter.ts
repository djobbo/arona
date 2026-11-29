import { UiSchema } from "@effect/ui";
import { ActionRow, Button, Container, createWorkerCommand, Text } from "@arona/discord/worker";
import * as Discord from "@arona/discord/worker";
import { Schema } from "effect";

const CounterMessage = UiSchema.TaggedEnum({ Clicked: {} });

export const Counter = Discord.component({
  name: "AlchemyCounter",
  props: Schema.Struct({}),
  model: Schema.Struct({ count: Schema.Finite }),
  message: CounterMessage,
}).make({
  init: () => ({ count: 0 }),
  update: {
    Clicked: ($) => $.evolve({ count: (count) => count + 1 }),
  },
  view: (h, model) =>
    Container(h, {
      children: [
        Text(h, `# Count: ${model.count}`),
        ActionRow(h, {
          children: [
            Button(h, {
              style: "Primary",
              onClick: CounterMessage.Clicked(),
              children: ["Add one"],
            }),
          ],
        }),
      ],
    }),
});

export const counter = createWorkerCommand("counter", {
  command: {
    name: "counter",
    description: "A resumable counter",
    type: 1,
  },
  component: Counter,
});
