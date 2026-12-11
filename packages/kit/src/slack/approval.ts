import { Blocks, component } from "@arona/platform-slack";
import * as Approval from "../components/approval";
import { buttonRow, line } from "./view";

/**
 * An approval request for Slack.
 *
 * Slack's Arona vocabulary has no text input, so the view omits the comment
 * control. A host that collects a comment through a Slack dialog can send the
 * `Commented` message; the model and events are the same as Discord's.
 */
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
    return Blocks(h, {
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
                  style: "primary",
                  onClick: Approval.Message.ClickedApprove(),
                },
                {
                  label: Approval.rejectLabel(h.props),
                  style: "danger",
                  onClick: Approval.Message.ClickedReject(),
                },
              ]),
            ]
          : []),
        ...(outcome === undefined ? [] : [line(h, outcome)]),
      ],
    });
  },
});
