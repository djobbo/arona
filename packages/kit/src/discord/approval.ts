import { Container, Label, Modal, TextInput, component } from "@arona/platform-discord";
import * as Approval from "../components/approval";
import { buttonRow, line } from "./view";

/** An approval request for Discord, with a modal comment box. */
export const ApprovalComponent = component({
  name: "KitApproval",
  props: Approval.Props,
  model: Approval.Model,
  message: Approval.Message,
  events: Approval.Event,
}).make({
  init: ($) => Approval.init($.props),
  update: ($, message) => {
    const next = Approval.transition($.model, message);
    return next.events.length === 0 ? next.model : $.set(next.model).emit(...next.events);
  },
  view: (h, model) => {
    const pending = !Approval.isDecided(model);
    const outcome = Approval.outcome(model);
    return Container(h, {
      children: [
        line(h, h.props.title),
        line(h, `Requested by ${h.props.requestedBy}`),
        ...(h.props.reason === undefined ? [] : [line(h, h.props.reason)]),
        ...(model.comment === null || model.comment.length === 0
          ? []
          : [line(h, `Comment: ${model.comment}`)]),
        ...(pending
          ? [
              buttonRow(h, [
                {
                  label: Approval.approveLabel(h.props),
                  style: "Success",
                  onClick: Approval.Message.ClickedApprove(),
                },
                {
                  label: Approval.rejectLabel(h.props),
                  style: "Danger",
                  onClick: Approval.Message.ClickedReject(),
                },
                {
                  label: Approval.commentLabel(h.props),
                  style: "Secondary",
                  disabled: model.drafting,
                  onClick: Approval.Message.ClickedComment(),
                },
              ]),
            ]
          : []),
        ...(outcome === undefined ? [] : [line(h, outcome)]),
        ...(model.drafting
          ? [
              Modal(h, {
                title: "Add a comment",
                onSubmit: (payload) =>
                  Approval.Message.Commented({ comment: payload.values["comment"] ?? "" }),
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
