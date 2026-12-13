import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { ActionRow, Container, Option, Select, Text, component } from "@arona/platform-discord";

const PollMessage = UiSchema.TaggedEnum({
  ChangedVote: { values: Schema.Array(Schema.String) },
});

export const Poll = component({
  name: "Poll",
  model: Schema.Struct({ votes: Schema.Array(Schema.String) }),
  message: PollMessage,
}).make({
  init: () => ({ votes: [] }),
  update: {
    ChangedVote: ($, message) => $.evolve({ votes: message.values }),
  },
  view: (h, model) =>
    Container(h, {
      children: [
        Text(h, "Which release should ship next?"),
        Text(h, "-# Pick one option."),
        Text(
          h,
          model.votes.length === 0 ? "No votes yet." : `Selected: \`${model.votes.join(", ")}\``,
        ),
        ActionRow(h, {
          children: [
            Select(h, {
              placeholder: "Choose an option",
              minValues: 1,
              maxValues: 1,
              onChange: (interaction) => PollMessage.ChangedVote({ values: interaction.values }),
              children: [
                Option(h, {
                  value: "a",
                  label: "Release A",
                  selected: model.votes.includes("a"),
                }),
                Option(h, {
                  value: "b",
                  label: "Release B",
                  selected: model.votes.includes("b"),
                }),
                Option(h, {
                  value: "c",
                  label: "Release C",
                  selected: model.votes.includes("c"),
                }),
              ],
            }),
          ],
        }),
      ],
    }),
});
