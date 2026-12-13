import * as Discord from "@arona/platform-discord";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

const PingMessage = UiSchema.TaggedEnum({
  Clicked: {},
});

const Ping = Discord.component({
  name: "Ping",
  model: Schema.Struct({ clicked: Schema.Finite }),
  message: PingMessage,
}).make({
  init: () => ({ clicked: 0 }),
  update: {
    Clicked: ($) => $.evolve({ clicked: (count) => count + 1 }),
  },
  view: (h, model) =>
    Discord.Container(h, {
      children: [
        Discord.Text(h, `Pong from a resumable session. Clicks: **${model.clicked}**`),
        Discord.ActionRow(h, {
          children: [
            Discord.Button(h, {
              style: "Primary",
              onClick: PingMessage.Clicked(),
              children: ["Ping again"],
            }),
          ],
        }),
      ],
    }),
});

export const ping = Discord.SlashCommand.make("ping", {
  description: "Check that the bot and its session store are alive",
  component: Ping,
});
