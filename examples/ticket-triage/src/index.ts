import { UiSchema } from "effect/ui";
import * as Discord from "@arona/platform-discord";
import {
  ActionRow,
  Button,
  Container,
  Intent,
  Option as SelectOption,
  Select,
  Separator,
  SlashCommand,
  Text,
} from "@arona/platform-discord";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Schema } from "effect";

const TriageMessage = UiSchema.TaggedEnum({
  Assign: { assigneeId: Schema.String },
  Escalate: {},
  Resolve: {},
  Reopen: {},
});

const TriageProps = Schema.Struct({
  id: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  requester: Schema.optional(Schema.String),
  priority: Schema.optional(Schema.String),
});

const Assignee = Schema.Struct({ id: Schema.String, label: Schema.String });
const defaultAssignees = [
  { id: "ada", label: "Ada" },
  { id: "grace", label: "Grace" },
  { id: "linus", label: "Linus" },
];

const TriageStatus = Schema.Literals(["open", "assigned", "escalated", "resolved"]);

const Triage = Discord.component({
  name: "TicketTriage",
  props: TriageProps,
  model: Schema.Struct({
    status: TriageStatus,
    assigneeId: Schema.NullOr(Schema.String),
    escalated: Schema.Boolean,
  }),
  message: TriageMessage,
}).make({
  init: () => ({ status: "open", assigneeId: null, escalated: false }),
  update: {
    Assign: ($, message) => {
      if (!defaultAssignees.some((assignee) => assignee.id === message.assigneeId)) {
        return $.model;
      }
      return $.set({
        ...$.model,
        status: "assigned",
        assigneeId: message.assigneeId,
      });
    },
    Escalate: ($) => $.set({ ...$.model, status: "escalated", escalated: true }),
    Resolve: ($) => $.set({ ...$.model, status: "resolved" }),
    Reopen: ($) => $.set({ ...$.model, status: "open", escalated: false }),
  },
  view: (h, model) => {
    const assignee = defaultAssignees.find((candidate) => candidate.id === model.assigneeId);
    const resolved = model.status === "resolved";
    const status =
      model.status === "resolved"
        ? `resolved by ${assignee?.label ?? "nobody"}`
        : model.status === "escalated"
          ? "escalated"
          : assignee === undefined
            ? "unassigned"
            : `assigned to ${assignee.label}`;
    return Container(h, {
      children: [
        Text(h, `# Ticket #${h.props.id ?? "1"}: ${h.props.title ?? "Untitled"}`),
        Text(
          h,
          `Requested by ${h.props.requester ?? "a user"} · priority ${h.props.priority ?? "normal"}`,
        ),
        Text(h, `Status: ${status}`),
        Separator(h),
        ActionRow(h, {
          children: [
            Select(h, {
              placeholder: "Assign to",
              disabled: resolved,
              onChange: (interaction) =>
                TriageMessage.Assign({ assigneeId: interaction.values[0] ?? "" }),
              children: defaultAssignees.map((candidate) =>
                SelectOption(h, {
                  value: candidate.id,
                  label: candidate.label,
                  selected: candidate.id === model.assigneeId,
                }),
              ),
            }),
          ],
        }),
        ActionRow(h, {
          children: [
            Button(h, {
              style: "Secondary",
              disabled: resolved || model.escalated,
              onClick: TriageMessage.Escalate(),
              children: ["Escalate"],
            }),
            Button(h, {
              style: resolved ? "Secondary" : "Success",
              onClick: resolved ? TriageMessage.Reopen() : TriageMessage.Resolve(),
              children: [resolved ? "Reopen" : "Resolve"],
            }),
          ],
        }),
      ],
    });
  },
});

const triage = SlashCommand.make("triage", {
  description: "Open a ticket triage card",
  options: {
    id: SlashCommand.string({ description: "Ticket id" }),
    title: SlashCommand.string({ description: "Ticket title" }),
    requester: SlashCommand.string({ description: "Who reported it" }),
    priority: SlashCommand.string({ description: "low, normal, or high" }),
  },
  component: Triage,
});

const triageBot = Discord.bot({
  name: "ticket-triage",
  commands: [triage],
  intents: [Intent.Guilds],
});

const program = Effect.gen(function* () {
  const config = yield* Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    clientId: Config.String("DISCORD_APP_ID"),
    devGuildId: Config.option(Config.String("DISCORD_DEV_GUILD_ID")),
  });

  return yield* Discord.program(triageBot, {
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
