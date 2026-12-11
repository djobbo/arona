import { Clock, Context, Data, Effect, Layer, Ref, Schema } from "effect";
import { jsonOf } from "./json";
import type { InteractionDescriptor } from "./interaction";
import { interactionJson } from "./interaction";
import { TimelineError, timelineError } from "./error";

const MountEvent = Schema.TaggedStruct("Mount", {
  seq: Schema.Int,
  at: Schema.Finite,
  platform: Schema.String,
  component: Schema.String,
  props: Schema.Json,
});

const SendEvent = Schema.TaggedStruct("Send", {
  seq: Schema.Int,
  at: Schema.Finite,
  platform: Schema.String,
  payload: Schema.Json,
});

const EditEvent = Schema.TaggedStruct("Edit", {
  seq: Schema.Int,
  at: Schema.Finite,
  platform: Schema.String,
  payload: Schema.Json,
});

const InteractionEvent = Schema.TaggedStruct("Interaction", {
  seq: Schema.Int,
  at: Schema.Finite,
  platform: Schema.String,
  interaction: Schema.Json,
});

const ClockEvent = Schema.TaggedStruct("Clock", {
  seq: Schema.Int,
  at: Schema.Finite,
  advancedBy: Schema.Finite,
});

/** One recorded fact from a mounted session. */
export const TimelineEvent = Schema.Union([
  MountEvent,
  SendEvent,
  EditEvent,
  InteractionEvent,
  ClockEvent,
]);

export type TimelineEvent = typeof TimelineEvent.Type;
export type MountEvent = typeof MountEvent.Type;
export type SendEvent = typeof SendEvent.Type;
export type EditEvent = typeof EditEvent.Type;
export type InteractionEvent = typeof InteractionEvent.Type;
export type ClockEvent = typeof ClockEvent.Type;

/** A timeline event before the recorder stamps its sequence and time. */
export type TimelineEventInput = Data.TaggedEnum<{
  Mount: Omit<MountEvent, "seq" | "at" | "_tag">;
  Send: Omit<SendEvent, "seq" | "at" | "_tag">;
  Edit: Omit<EditEvent, "seq" | "at" | "_tag">;
  Interaction: Omit<InteractionEvent, "seq" | "at" | "_tag">;
  Clock: Omit<ClockEvent, "seq" | "at" | "_tag">;
}>;

/** Constructors for recorder inputs, so callers never write a `_tag` literal. */
export const TimelineEventInput = Data.taggedEnum<TimelineEventInput>();

/** A recorded session, ordered by `seq`. */
export const Timeline = Schema.Struct({
  version: Schema.Literal(1),
  events: Schema.Array(TimelineEvent),
});

export type Timeline = typeof Timeline.Type;

/** Records session facts and stamps each one with an increasing sequence. */
export class Recorder extends Context.Service<
  Recorder,
  {
    readonly record: (event: TimelineEventInput) => Effect.Effect<void>;
    readonly events: Effect.Effect<ReadonlyArray<TimelineEvent>>;
    readonly timeline: Effect.Effect<Timeline>;
  }
>()("@arona/testing/Recorder") {
  /** Creates a recorder backed by a fresh `Ref`. */
  static readonly make: Effect.Effect<Recorder["Service"]> = Effect.gen(function* () {
    const events = yield* Ref.make<ReadonlyArray<TimelineEvent>>([]);
    const sequence = yield* Ref.make(0);

    const record = (event: TimelineEventInput): Effect.Effect<void> =>
      Effect.gen(function* () {
        const seq = yield* Ref.getAndUpdate(sequence, (current) => current + 1);
        const at = yield* Clock.currentTimeMillis;
        const stamped: TimelineEvent = (() => {
          switch (event._tag) {
            case "Mount":
              return { ...event, seq, at };
            case "Send":
              return { ...event, seq, at };
            case "Edit":
              return { ...event, seq, at };
            case "Interaction":
              return { ...event, seq, at };
            case "Clock":
              return { ...event, seq, at };
          }
        })();
        yield* Ref.update(events, (current) => [...current, stamped]);
      });

    return {
      record,
      events: Ref.get(events),
      timeline: Ref.get(events).pipe(Effect.map((events) => ({ version: 1, events }))),
    };
  });

  static readonly layer: Layer.Layer<Recorder> = Layer.effect(Recorder, Recorder.make);

  /** A recorder layer that keeps a caller-owned recorder in the context. */
  static readonly layerFrom = (service: Recorder["Service"]): Layer.Layer<Recorder> =>
    Layer.succeed(Recorder, service);
}

/** Records one send payload. */
export const recordSend = (
  platform: string,
  payload: unknown,
): Effect.Effect<void, never, Recorder> =>
  Effect.gen(function* () {
    const recorder = yield* Recorder;
    yield* recorder.record(TimelineEventInput.Send({ platform, payload: jsonOf(payload) }));
  });

/** Records one edit payload. */
export const recordEdit = (
  platform: string,
  payload: unknown,
): Effect.Effect<void, never, Recorder> =>
  Effect.gen(function* () {
    const recorder = yield* Recorder;
    yield* recorder.record(TimelineEventInput.Edit({ platform, payload: jsonOf(payload) }));
  });

/** Records one dispatched interaction. */
export const recordInteraction = (
  platform: string,
  interaction: InteractionDescriptor,
): Effect.Effect<void, never, Recorder> =>
  Effect.gen(function* () {
    const recorder = yield* Recorder;
    yield* recorder.record(
      TimelineEventInput.Interaction({
        platform,
        interaction: interactionJson(interaction),
      }),
    );
  });

/** Encodes a timeline as pretty JSON for a fixture file. */
export const encodeTimeline = (timeline: Timeline): string =>
  JSON.stringify(Schema.encodeSync(Timeline)(timeline), null, 2);

/** Decodes a timeline fixture, wrapping schema issues in `TimelineError`. */
export const decodeTimeline = (json: string): Effect.Effect<Timeline, TimelineError> =>
  Schema.decodeEffect(Schema.fromJsonString(Timeline))(json).pipe(
    Effect.mapError((cause) => timelineError("Could not decode the recorded timeline", cause)),
  );
