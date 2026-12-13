import {
  ActionRow,
  Button,
  Container,
  Text,
  component as discordComponent,
} from "@arona/platform-discord";
import {
  Actions,
  Blocks,
  Button as SlackButton,
  Section,
  Text as SlackText,
  component as slackComponent,
} from "@arona/platform-slack";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { definePlayground, scene } from "../../src/descriptor";

const CounterMessage = UiSchema.TaggedEnum({ ClickedIncrement: {} });

const props = Schema.Struct({ step: Schema.Finite });

const model = Schema.Struct({ count: Schema.Finite });

/** A Discord counter whose increment comes from props. */
export const DiscordCounter = discordComponent({
  name: "PlaygroundDiscordCounter",
  props,
  model,
  message: CounterMessage,
}).make({
  init: () => ({ count: 0 }),
  update: {
    ClickedIncrement: ($) => $.evolve({ count: (count) => count + $.props.step }),
  },
  view: (h, current) =>
    Container(h, {
      children: [
        Text(h, `Count: ${current.count}`),
        ActionRow(h, {
          children: [
            Button(h, {
              style: "Primary",
              onClick: CounterMessage.ClickedIncrement(),
              children: ["+1"],
            }),
          ],
        }),
      ],
    }),
});

/** A Slack counter with the same model, for side-by-side renders. */
export const SlackCounter = slackComponent({
  name: "PlaygroundSlackCounter",
  props,
  model,
  message: CounterMessage,
}).make({
  init: () => ({ count: 0 }),
  update: {
    ClickedIncrement: ($) => $.evolve({ count: (count) => count + $.props.step }),
  },
  view: (h, current) =>
    Blocks(h, {
      children: [
        Section(h, { children: [SlackText(h, `Count: ${current.count}`)] }),
        Actions(h, {
          children: [
            SlackButton(h, {
              onClick: CounterMessage.ClickedIncrement(),
              children: ["+1"],
            }),
          ],
        }),
      ],
    }),
});

/** The fixture module a playground entry loads through Vite SSR. */
export default definePlayground({
  title: "Playground fixture",
  scenarios: [
    scene("counter", {
      title: "Counter",
      description: "One model rendered on both platforms.",
      discord: { component: DiscordCounter, props: { step: 1 } },
      slack: { component: SlackCounter, props: { step: 1 } },
    }),
    scene("discord-only", {
      title: "Discord only",
      discord: { component: DiscordCounter, props: { step: 2 } },
    }),
  ],
});
