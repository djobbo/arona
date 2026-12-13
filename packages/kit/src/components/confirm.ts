import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { decide, type Decision } from "./decision";

/**
 * A destructive or consequential action behind an explicit confirm and
 * cancel. Both outcomes are terminal and idempotent: a repeated click cannot
 * move a decided request, so a retried interaction cannot confirm twice.
 */

export const Props = Schema.Struct({
  /** The question the reader answers, such as "Delete #general?". */
  prompt: Schema.String,
  /** Optional context shown under the question. */
  detail: Schema.optional(Schema.String),
  confirmLabel: Schema.optional(Schema.String),
  cancelLabel: Schema.optional(Schema.String),
  /** Styles the confirm control as dangerous. */
  destructive: Schema.optional(Schema.Boolean),
});

export type Props = typeof Props.Type;

export const Status = Schema.Literals(["pending", "confirmed", "cancelled"]);

export type Status = typeof Status.Type;

export const Model = Schema.Struct({ status: Status });

export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  ClickedConfirm: {},
  ClickedCancel: {},
});

export type Message = typeof Message.Type;

export const Event = UiSchema.TaggedEnum({
  Confirmed: {},
  Cancelled: {},
});

export type Event = typeof Event.Type;

/** A pending confirmation. */
export const init = (_props: Props): Model => ({ status: "pending" });

/** Whether the request has been answered. */
export const isSettled = (model: Model): boolean => model.status !== "pending";

/** The pure update every platform wraps. */
export const transition = (model: Model, message: Message): Decision<Model, Event> =>
  Message.match(message, {
    ClickedConfirm: () =>
      model.status === "pending"
        ? decide<Model, Event>({ status: "confirmed" }, [Event.Confirmed()])
        : decide<Model, Event>(model),
    ClickedCancel: () =>
      model.status === "pending"
        ? decide<Model, Event>({ status: "cancelled" }, [Event.Cancelled()])
        : decide<Model, Event>(model),
  });

/** The confirm control's visible label. */
export const confirmLabel = (props: Props): string => props.confirmLabel ?? "Confirm";

/** The cancel control's visible label. */
export const cancelLabel = (props: Props): string => props.cancelLabel ?? "Cancel";

/** The line that reports the outcome after a decision. */
export const outcome = (model: Model): string | undefined => {
  switch (model.status) {
    case "confirmed":
      return "Confirmed.";
    case "cancelled":
      return "Cancelled.";
    case "pending":
      return undefined;
  }
};
