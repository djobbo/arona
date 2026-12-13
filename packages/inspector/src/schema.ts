import { Schema } from "effect";
import { SecureRandom } from "effect/crypto";

/**
 * The kinds of events the inspector understands.
 *
 * A session event marks activity for a mounted chat session, an interaction is
 * a routed platform interaction, render/edit events describe a view update, an
 * error is a failed operation, a command is a slash command request, and a
 * latency event records the duration of any traced operation.
 */
export const EventKind = Schema.Literals([
  "session",
  "interaction",
  "render",
  "edit",
  "error",
  "command",
  "latency",
]);
export type EventKind = typeof EventKind.Type;

/** Every event kind, in a stable order for summaries and dashboards. */
export const eventKinds: ReadonlyArray<EventKind> = [
  "session",
  "interaction",
  "render",
  "edit",
  "error",
  "command",
  "latency",
];

/** The outcome of the operation an event describes. */
export const EventOutcome = Schema.Literals(["ok", "error", "cancelled"]);
export type EventOutcome = typeof EventOutcome.Type;

const eventFields = {
  kind: EventKind,
  /** The mounted Arona session this event belongs to. */
  sessionId: Schema.optional(Schema.String),
  /** The renderer component that produced the event. */
  component: Schema.optional(Schema.String),
  /** The host platform, for example `discord` or `slack`. */
  platform: Schema.optional(Schema.String),
  /** The platform interaction id, if one was involved. */
  interactionId: Schema.optional(Schema.String),
  /** The slash command name, when `kind` is `command`. */
  command: Schema.optional(Schema.String),
  /** How long the operation took, in milliseconds. */
  durationMs: Schema.optional(Schema.Finite),
  /** Stable machine-readable error code, for example `session/not-found`. */
  errorCode: Schema.optional(Schema.String),
  /** A short, already-redacted human description. */
  message: Schema.optional(Schema.String),
  outcome: Schema.optional(EventOutcome),
  /** Redacted JSON payload: props, event data, or a replay fragment. */
  payload: Schema.optional(Schema.Json),
  /** Redacted low-cardinality attributes, typically span attributes. */
  attributes: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
} as const;

/** One structured inspector event. */
export const InspectorEvent = Schema.Struct({
  id: Schema.String,
  /** Epoch milliseconds. */
  timestamp: Schema.Finite,
  ...eventFields,
});
export type InspectorEvent = typeof InspectorEvent.Type;

/** The caller-facing shape of a new event; `id` and `timestamp` are filled in. */
export const EventInput = Schema.Struct({
  id: Schema.optional(Schema.String),
  /** Epoch milliseconds. Defaults to the clock when recorded. */
  timestamp: Schema.optional(Schema.Finite),
  ...eventFields,
});

export type EventInput = typeof EventInput.Type;

/** A sortable, URL-safe id for one inspector event. */
export const makeEventId = (): string => SecureRandom.ulidUnsafe();

/** Builds a complete event, filling in the id and timestamp when absent. */
export const makeEvent = (input: EventInput, timestamp: number): InspectorEvent => ({
  ...input,
  id: input.id ?? makeEventId(),
  timestamp: input.timestamp ?? timestamp,
});
