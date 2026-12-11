import { Clock, Duration, Stream } from "effect";
import { Schema } from "effect";
import { Subscription, UiSchema } from "effect/ui";

/**
 * A countdown to an absolute deadline.
 *
 * The deadline and the observed time are both epoch milliseconds in the
 * Model, so a durable host can restore a message after a restart and show the
 * right remaining time. The component never reads the ambient clock on its
 * own: `init` takes `now` from props, and an optional `tickEveryMs` prop
 * starts a Subscription that sends `Ticked` with the Effect clock. A host
 * with a durable scheduler can send the same message itself instead.
 */

export const Props = Schema.Struct({
  /** The instant the SLA ends, in epoch milliseconds. */
  deadline: Schema.Finite,
  /** The instant the render was prepared, in epoch milliseconds. */
  now: Schema.Finite,
  label: Schema.optional(Schema.String),
  expiredLabel: Schema.optional(Schema.String),
  /** Starts a clock Subscription at this interval while time remains. */
  tickEveryMs: Schema.optional(Schema.Finite),
  /** Draws attention at or below this many milliseconds remaining. */
  warningMs: Schema.optional(Schema.Finite),
});

export type Props = typeof Props.Type;

export const Model = Schema.Struct({
  deadline: Schema.Finite,
  now: Schema.Finite,
});

export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  Ticked: { now: Schema.Finite },
});

export type Message = typeof Message.Type;

/** Keeps the deadline and adopts the observed time. */
export const init = (props: Props): Model => ({ deadline: props.deadline, now: props.now });

/** The pure update every platform wraps. */
export const transition = (model: Model, message: Message): Model =>
  Message.match(message, {
    Ticked: ({ now }) => ({ ...model, now }),
  });

/** Milliseconds left, never negative. */
export const remainingMs = (model: Model): number => Math.max(0, model.deadline - model.now);

/** Whether the deadline has passed. */
export const isExpired = (model: Model): boolean => model.now >= model.deadline;

export const Urgency = Schema.Literals(["ok", "warning", "expired"]);

export type Urgency = typeof Urgency.Type;

/** How close the deadline is, for styling. */
export const urgency = (model: Model, props: Props): Urgency => {
  if (isExpired(model)) return "expired";
  const warning = props.warningMs ?? 0;
  return warning > 0 && remainingMs(model) <= warning ? "warning" : "ok";
};

/**
 * Formats a remaining duration as days, hours, minutes and seconds.
 *
 * It keeps the two largest non-zero units, so a long deadline stays short and
 * the final minute still counts down every second.
 */
export const formatRemaining = (millis: number): string => {
  const total = Math.max(0, Math.floor(millis / 1000));
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const seconds = total % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
};

/** The visible countdown line. */
export const caption = (model: Model, props: Props): string => {
  if (isExpired(model)) return props.expiredLabel ?? `${props.label ?? "SLA"} expired`;
  return `${props.label ?? "SLA"}: ${formatRemaining(remainingMs(model))} remaining`;
};

/**
 * The clock Subscription for a configured countdown.
 *
 * Returning an empty list when no interval is set, or once the deadline has
 * passed, keeps the runtime from holding a timer for a finished message. The
 * update after each tick re-evaluates this function.
 */
export const tickSubscriptions = (
  model: Model,
  props: Props,
): ReadonlyArray<Subscription.Subscription<Message>> => {
  const interval = props.tickEveryMs;
  if (interval === undefined || interval <= 0 || isExpired(model)) return [];
  return [
    Subscription.make(
      "kit/sla/tick",
      Stream.tick(Duration.millis(interval)).pipe(
        Stream.mapEffect(() => Clock.currentTimeMillis),
        Stream.map((now) => Message.Ticked({ now })),
      ),
    ),
  ];
};

/** The parts of a durable session an SLA can resume from. */
export interface ExpiringSession {
  readonly expiresAt?: number | undefined;
}

/**
 * Reads a durable session's expiry into SLA props.
 *
 * Returns `undefined` when the session has no expiry, so callers can skip the
 * component rather than render a timer that never ends.
 */
export const fromSession = (
  session: ExpiringSession,
  now: number,
  options: { readonly label?: string | undefined; readonly tickEveryMs?: number | undefined } = {},
): Props | undefined => {
  if (session.expiresAt === undefined) return undefined;
  return {
    deadline: session.expiresAt,
    now,
    ...(options.label === undefined ? {} : { label: options.label }),
    ...(options.tickEveryMs === undefined ? {} : { tickEveryMs: options.tickEveryMs }),
  };
};
