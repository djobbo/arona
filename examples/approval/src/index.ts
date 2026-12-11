import { UiSchema } from "effect/ui";
import * as Discord from "@arona/platform-discord";
import {
  ActionRow,
  Button,
  Container,
  Intent,
  Label,
  Modal,
  SlashCommand,
  Text,
  TextInput,
} from "@arona/platform-discord";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Schema } from "effect";

const ApprovalMessage = UiSchema.TaggedEnum({
  Approve: {},
  Reject: {},
  OpenComment: {},
  Commented: { comment: Schema.String },
  CancelComment: {},
});

const ApprovalProps = Schema.Struct({
  title: Schema.optional(Schema.String),
  requestedBy: Schema.optional(Schema.String),
});

const ApprovalStatus = Schema.Literals(["pending", "approved", "rejected"]);

const Approval = Discord.component({
  name: "Approval",
  props: ApprovalProps,
  model: Schema.Struct({
    status: ApprovalStatus,
    comment: Schema.NullOr(Schema.String),
    drafting: Schema.Boolean,
  }),
  message: ApprovalMessage,
}).make({
  init: () => ({ status: "pending", comment: null, drafting: false }),
  update: {
    Approve: ($) => $.set({ ...$.model, status: "approved", drafting: false }),
    Reject: ($) => $.set({ ...$.model, status: "rejected", drafting: false }),
    OpenComment: ($) => $.set({ ...$.model, drafting: true }),
    Commented: ($, message) => $.set({ ...$.model, comment: message.comment, drafting: false }),
    CancelComment: ($) => $.set({ ...$.model, drafting: false }),
  },
  view: (h, model) => {
    const pending = model.status === "pending";
    const statusLine =
      model.status === "approved"
        ? "Approved."
        : model.status === "rejected"
          ? "Rejected."
          : "Waiting for a decision.";
    return Container(h, {
      children: [
        Text(h, `# ${h.props.title ?? "Approval request"}`),
        Text(h, `Requested by ${h.props.requestedBy ?? "a teammate"}.`),
        Text(h, statusLine),
        ...(model.comment === null ? [] : [Text(h, `Comment: ${model.comment}`)]),
        ...(pending
          ? [
              ActionRow(h, {
                children: [
                  Button(h, {
                    style: "Success",
                    onClick: ApprovalMessage.Approve(),
                    children: ["Approve"],
                  }),
                  Button(h, {
                    style: "Danger",
                    onClick: ApprovalMessage.Reject(),
                    children: ["Reject"],
                  }),
                  Button(h, {
                    style: "Secondary",
                    disabled: model.drafting,
                    onClick: ApprovalMessage.OpenComment(),
                    children: ["Add comment"],
                  }),
                ],
              }),
            ]
          : []),
        ...(model.drafting
          ? [
              Modal(h, {
                title: "Add a comment",
                onSubmit: (payload) =>
                  ApprovalMessage.Commented({
                    comment: payload.values["comment"] ?? "",
                  }),
                children: [
                  Label(h, {
                    label: "Comment",
                    children: [TextInput(h, { name: "comment", maxLength: 500 })],
                  }),
                ],
              }),
            ]
          : []),
      ],
    });
  },
});

const approval = SlashCommand.make("approval", {
  description: "Ask for approval in this channel",
  options: {
    title: SlashCommand.string({ description: "What are you approving?" }),
    requestedBy: SlashCommand.string({ description: "Who is asking?" }),
  },
  component: Approval,
});

const approvalBot = Discord.bot({
  name: "approval",
  commands: [approval],
  intents: [Intent.Guilds],
});

const program = Effect.gen(function* () {
  const config = yield* Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    clientId: Config.String("DISCORD_APP_ID"),
    devGuildId: Config.option(Config.String("DISCORD_DEV_GUILD_ID")),
  });

  return yield* Discord.program(approvalBot, {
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
