import { UiSchema } from "effect/ui";
import * as Discord from "@arona/platform-discord";
import { ActionRow, Button, Container, Intent, SlashCommand, Text } from "@arona/platform-discord";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Schema } from "effect";

const PollMessage = UiSchema.TaggedEnum({
  Voted: { optionId: Schema.String, voterId: Schema.String },
  ClosePoll: {},
});

const PollProps = Schema.Struct({
  question: Schema.optional(Schema.String),
  /** Comma-separated labels, for a compact slash command. */
  options: Schema.optional(Schema.String),
});

const Ballot = Schema.Struct({ optionId: Schema.String, voterId: Schema.String });

const defaultOptions = ["Ship it", "Wait", "Needs work"];

const labelsOf = (props: { readonly options?: string | undefined }): ReadonlyArray<string> => {
  const parsed = (props.options ?? "")
    .split(",")
    .map((label) => label.trim())
    .filter((label) => label.length > 0);
  return parsed.length > 0 ? parsed : defaultOptions;
};

const Poll = Discord.component({
  name: "Poll",
  props: PollProps,
  model: Schema.Struct({
    options: Schema.Array(Schema.String),
    ballots: Schema.Array(Ballot),
    closed: Schema.Boolean,
  }),
  message: PollMessage,
}).make({
  init: ($) => ({ options: labelsOf($.props), ballots: [], closed: false }),
  update: {
    Voted: ($, message) => {
      const voted = $.model.ballots.some((ballot) => ballot.voterId === message.voterId);
      if ($.model.closed || voted) return $.model;
      if (!$.model.options.includes(message.optionId)) return $.model;
      return $.evolve({
        ballots: (ballots) => [
          ...ballots,
          { optionId: message.optionId, voterId: message.voterId },
        ],
      });
    },
    ClosePoll: ($) => $.evolve({ closed: () => true }),
  },
  view: (h, model) => {
    const total = model.ballots.length;
    const rows = model.options.map((option) => {
      const votes = model.ballots.filter((ballot) => ballot.optionId === option).length;
      const share = total === 0 ? 0 : Math.round((votes / total) * 100);
      return Text(h, `${option}: ${votes} vote${votes === 1 ? "" : "s"} (${share}%)`);
    });
    return Container(h, {
      children: [
        Text(h, `# ${h.props.question ?? "Quick poll"}`),
        ...rows,
        Text(h, `-# ${total} vote${total === 1 ? "" : "s"}${model.closed ? " · closed" : ""}`),
        ActionRow(h, {
          children: model.options.map((option) =>
            Button(h, {
              style: "Secondary",
              disabled: model.closed,
              onClick: (interaction) =>
                PollMessage.Voted({
                  optionId: option,
                  voterId: interaction.user?.id ?? "anonymous",
                }),
              children: [option],
            }),
          ),
        }),
        ActionRow(h, {
          children: [
            Button(h, {
              style: "Danger",
              disabled: model.closed,
              onClick: PollMessage.ClosePoll(),
              children: ["Close poll"],
            }),
          ],
        }),
      ],
    });
  },
});

const poll = SlashCommand.make("poll", {
  description: "Start a quick poll",
  options: {
    question: SlashCommand.string({ description: "The question" }),
    options: SlashCommand.string({
      description: "Comma-separated choices",
    }),
  },
  component: Poll,
});

const pollBot = Discord.bot({
  name: "poll",
  commands: [poll],
  intents: [Intent.Guilds],
});

const program = Effect.gen(function* () {
  const config = yield* Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    clientId: Config.String("DISCORD_APP_ID"),
    devGuildId: Config.option(Config.String("DISCORD_DEV_GUILD_ID")),
  });

  return yield* Discord.program(pollBot, {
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
