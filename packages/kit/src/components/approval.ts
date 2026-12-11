import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { decide, type Decision } from "./decision";

/**
 * An approval request with approve, reject and comment.
 *
 * Comment entry is a platform capability. Discord renders a modal text input
 * on the `ClickedComment` message; Slack Block Kit has no text input, so its
 * view only shows a comment a host submitted. Both components accept the
 * `Commented` message, so a workflow that collects text elsewhere still works
 * on Slack.
 */

export const Props = Schema.Struct({
  title: Schema.String,
  /** Who asked, such as a display name or mention. */
  requestedBy: Schema.String,
  reason: Schema.optional(Schema.String),
  approveLabel: Schema.optional(Schema.String),
  rejectLabel: Schema.optional(Schema.String),
  commentLabel: Schema.optional(Schema.String),
});

export type Props = typeof Props.Type;

export const Status = Schema.Literals(["pending", "approved", "rejected"]);

export type Status = typeof Status.Type;

export const Model = Schema.Struct({
  status: Status,
  comment: Schema.NullOr(Schema.String),
  /** Whether the platform modal for a comment is open. */
  drafting: Schema.Boolean,
});

export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  ClickedApprove: {},
  ClickedReject: {},
  ClickedComment: {},
  Commented: { comment: Schema.String },
  CancelledComment: {},
});

export type Message = typeof Message.Type;

export const Event = UiSchema.TaggedEnum({
  Approved: { comment: Schema.NullOr(Schema.String) },
  Rejected: { comment: Schema.NullOr(Schema.String) },
  Commented: { comment: Schema.String },
});

export type Event = typeof Event.Type;

/** A pending request. */
export const init = (_props: Props): Model => ({
  status: "pending",
  comment: null,
  drafting: false,
});

/** Whether the request has been decided. */
export const isDecided = (model: Model): boolean => model.status !== "pending";

/** The pure update every platform wraps. */
export const transition = (model: Model, message: Message): Decision<Model, Event> =>
  Message.match(message, {
    ClickedApprove: () =>
      model.status === "pending"
        ? decide<Model, Event>({ ...model, status: "approved", drafting: false }, [
            Event.Approved({ comment: model.comment }),
          ])
        : decide<Model, Event>(model),
    ClickedReject: () =>
      model.status === "pending"
        ? decide<Model, Event>({ ...model, status: "rejected", drafting: false }, [
            Event.Rejected({ comment: model.comment }),
          ])
        : decide<Model, Event>(model),
    ClickedComment: () =>
      model.status === "pending"
        ? decide<Model, Event>({ ...model, drafting: true })
        : decide<Model, Event>(model),
    Commented: ({ comment }) => {
      if (model.status !== "pending") return decide<Model, Event>(model);
      const trimmed = comment.trim();
      return decide<Model, Event>({ ...model, comment: trimmed, drafting: false }, [
        Event.Commented({ comment: trimmed }),
      ]);
    },
    CancelledComment: () =>
      model.drafting
        ? decide<Model, Event>({ ...model, drafting: false })
        : decide<Model, Event>(model),
  });

/** The approve control's visible label. */
export const approveLabel = (props: Props): string => props.approveLabel ?? "Approve";

/** The reject control's visible label. */
export const rejectLabel = (props: Props): string => props.rejectLabel ?? "Reject";

/** The comment control's visible label. */
export const commentLabel = (props: Props): string => props.commentLabel ?? "Add comment";

/** The decided outcome, or `undefined` while pending. */
export const outcome = (model: Model): string | undefined => {
  switch (model.status) {
    case "approved":
      return "Approved.";
    case "rejected":
      return "Rejected.";
    case "pending":
      return undefined;
  }
};
