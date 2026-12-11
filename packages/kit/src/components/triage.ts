import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { decide, type Decision } from "./decision";

/**
 * A ticket triage card: assign, escalate, resolve and reopen.
 *
 * Resolving is terminal until an explicit reopen, so a late duplicate click
 * cannot move a closed ticket. An assignment must name one of the declared
 * assignees, which keeps a stale or forged id from changing the card.
 */

export const Priority = Schema.Literals(["low", "normal", "high"]);

export type Priority = typeof Priority.Type;

export const Ticket = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  requester: Schema.String,
  priority: Priority,
  category: Schema.optional(Schema.String),
  summary: Schema.optional(Schema.String),
});

export type Ticket = typeof Ticket.Type;

export const Assignee = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
});

export type Assignee = typeof Assignee.Type;

export const Props = Schema.Struct({
  ticket: Ticket,
  assignees: Schema.Array(Assignee),
});

export type Props = typeof Props.Type;

export const Status = Schema.Literals(["open", "assigned", "escalated", "resolved"]);

export type Status = typeof Status.Type;

export const Model = Schema.Struct({
  status: Status,
  assigneeId: Schema.NullOr(Schema.String),
  escalated: Schema.Boolean,
});

export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  ClickedAssign: { assigneeId: Schema.String },
  ClickedEscalate: {},
  ClickedResolve: {},
  ClickedReopen: {},
});

export type Message = typeof Message.Type;

export const Event = UiSchema.TaggedEnum({
  Assigned: { assigneeId: Schema.String },
  Escalated: {},
  Resolved: {},
  Reopened: {},
});

export type Event = typeof Event.Type;

/** An open, unassigned card. */
export const init = (_props: Props): Model => ({
  status: "open",
  assigneeId: null,
  escalated: false,
});

/** Whether the ticket has been resolved. */
export const isResolved = (model: Model): boolean => model.status === "resolved";

/** The pure update every platform wraps. */
export const transition = (model: Model, message: Message, props: Props): Decision<Model, Event> =>
  Message.match(message, {
    ClickedAssign: ({ assigneeId }) => {
      if (isResolved(model)) return decide<Model, Event>(model);
      if (!props.assignees.some((assignee) => assignee.id === assigneeId))
        return decide<Model, Event>(model);
      return decide<Model, Event>({ ...model, status: "assigned", assigneeId }, [
        Event.Assigned({ assigneeId }),
      ]);
    },
    ClickedEscalate: () =>
      isResolved(model) || model.escalated
        ? decide<Model, Event>(model)
        : decide<Model, Event>({ ...model, status: "escalated", escalated: true }, [
            Event.Escalated(),
          ]),
    ClickedResolve: () =>
      isResolved(model)
        ? decide<Model, Event>(model)
        : decide<Model, Event>({ ...model, status: "resolved" }, [Event.Resolved()]),
    ClickedReopen: () =>
      isResolved(model)
        ? decide<Model, Event>({ status: "open", assigneeId: null, escalated: false }, [
            Event.Reopened(),
          ])
        : decide<Model, Event>(model),
  });

/** The visible assignee name, or "Unassigned". */
export const assigneeLabel = (model: Model, props: Props): string => {
  if (model.assigneeId === null) return "Unassigned";
  const match = props.assignees.find((assignee) => assignee.id === model.assigneeId);
  return match?.label ?? "Unassigned";
};

/** A compact status line for the card header. */
export const statusLine = (model: Model, props: Props): string => {
  const ticket = props.ticket;
  const parts = [`#${ticket.id}`, ticket.priority, model.status, assigneeLabel(model, props)];
  if (model.escalated && model.status !== "escalated") parts.push("escalated");
  return parts.join(" · ");
};

/** The assign control's visible label. */
export const assignLabel = (assignee: Assignee): string => `Assign ${assignee.label}`;

/** The resolve or reopen control, depending on the current state. */
export const resolveLabel = (model: Model): string => (isResolved(model) ? "Reopen" : "Resolve");
