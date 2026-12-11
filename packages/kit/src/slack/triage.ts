import { Blocks, component } from "@arona/platform-slack";
import * as Triage from "../components/triage";
import { limitsFor } from "../limits";
import { buttonRows, line } from "./view";

const limits = limitsFor("slack");
const maxAssignees = limits.listItemsPerMessage;

/** A ticket triage card for Slack. */
export const TriageComponent = component({
  name: "KitTriage",
  props: Triage.Props,
  model: Triage.Model,
  message: Triage.Message,
  events: Triage.Event,
}).make({
  init: ($) => Triage.init($.props),
  update: ($, message) => {
    const next = Triage.transition($.model, message, $.props);
    return next.events.length === 0 ? next.model : $.set(next.model).emit(...next.events);
  },
  view: (h, model) => {
    const ticket = h.props.ticket;
    const resolved = Triage.isResolved(model);
    const assignees = h.props.assignees.slice(0, maxAssignees);
    const hidden = h.props.assignees.length - assignees.length;
    return Blocks(h, {
      children: [
        line(h, ticket.title),
        line(h, Triage.statusLine(model, h.props)),
        line(h, `Requested by ${ticket.requester}`),
        ...(ticket.category === undefined ? [] : [line(h, `Category: ${ticket.category}`)]),
        ...(ticket.summary === undefined ? [] : [line(h, ticket.summary)]),
        ...buttonRows(
          h,
          assignees.map((assignee) => ({
            label: Triage.assignLabel(assignee),
            ...(model.assigneeId === assignee.id ? { style: "primary" as const } : {}),
            disabled: resolved,
            onClick: Triage.Message.ClickedAssign({ assigneeId: assignee.id }),
          })),
        ),
        ...(hidden > 0 ? [line(h, `${hidden} more assignees are not shown.`)] : []),
        ...buttonRows(h, [
          {
            label: "Escalate",
            style: "danger",
            disabled: resolved || model.escalated,
            onClick: Triage.Message.ClickedEscalate(),
          },
          {
            label: Triage.resolveLabel(model),
            ...(resolved ? {} : { style: "primary" as const }),
            onClick: resolved ? Triage.Message.ClickedReopen() : Triage.Message.ClickedResolve(),
          },
        ]),
      ],
    });
  },
});
