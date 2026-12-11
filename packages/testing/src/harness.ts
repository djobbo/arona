import { Duration, Effect, Ref, Schema } from "effect";
import { assertionError, HarnessAssertionError, UnsupportedInteractionError } from "./error";
import { jsonOf } from "./json";
import type { InteractionDescriptor } from "./interaction";
import { TimelineEventInput, type Recorder, type Timeline, type TimelineEvent } from "./recorder";

/** The typed failures a harness operation can raise. */
export type HarnessError = HarnessAssertionError | UnsupportedInteractionError;

/** One platform's captured message payloads. */
export interface MessageCapture<Payload> {
  readonly recordSend: (payload: Payload) => Effect.Effect<void>;
  readonly recordEdit: (payload: Payload) => Effect.Effect<void>;
  readonly sent: Effect.Effect<ReadonlyArray<Payload>>;
  readonly edits: Effect.Effect<ReadonlyArray<Payload>>;
  readonly latest: Effect.Effect<Payload | undefined>;
  /** Number of sends plus edits observed so far. */
  readonly count: Effect.Effect<number>;
}

/** Creates a `Ref`-backed send/edit log for a fake platform client. */
export const makeMessageCapture = <Payload>(
  platform: string,
  recorder: Recorder["Service"],
): Effect.Effect<MessageCapture<Payload>> =>
  Effect.gen(function* () {
    const sent = yield* Ref.make<ReadonlyArray<Payload>>([]);
    const edits = yield* Ref.make<ReadonlyArray<Payload>>([]);
    return {
      recordSend: (payload) =>
        Effect.gen(function* () {
          yield* Ref.update(sent, (current) => [...current, payload]);
          yield* recorder.record(TimelineEventInput.Send({ platform, payload: jsonOf(payload) }));
        }),
      recordEdit: (payload) =>
        Effect.gen(function* () {
          yield* Ref.update(edits, (current) => [...current, payload]);
          yield* recorder.record(TimelineEventInput.Edit({ platform, payload: jsonOf(payload) }));
        }),
      sent: Ref.get(sent),
      edits: Ref.get(edits),
      latest: Effect.gen(function* () {
        const currentEdits = yield* Ref.get(edits);
        const lastEdit = currentEdits[currentEdits.length - 1];
        if (lastEdit !== undefined) return lastEdit;
        const currentSent = yield* Ref.get(sent);
        return currentSent[currentSent.length - 1];
      }),
      count: Effect.all([Ref.get(sent), Ref.get(edits)], { concurrency: "unbounded" }).pipe(
        Effect.map(([sent, edits]) => sent.length + edits.length),
      ),
    };
  });

/**
 * The shared surface of every platform harness.
 *
 * Payloads stay typed per platform: the common interface never erases a
 * Discord snapshot into a Slack one. `dispatch` takes the platform-neutral
 * descriptor a recorder stores.
 */
export interface Harness<Platform extends string, Payload> {
  readonly platform: Platform;
  readonly component: string;
  readonly events: Effect.Effect<ReadonlyArray<TimelineEvent>>;
  readonly timeline: Effect.Effect<Timeline>;
  readonly sent: Effect.Effect<ReadonlyArray<Payload>>;
  readonly edits: Effect.Effect<ReadonlyArray<Payload>>;
  readonly latest: Effect.Effect<Payload | undefined>;
  /** The text visible in the newest payload. */
  readonly text: Effect.Effect<string>;
  readonly dispatch: (interaction: InteractionDescriptor) => Effect.Effect<void, HarnessError>;
  /** Clicks the first interactive control, or the one with `customId`. */
  readonly click: (customId?: string) => Effect.Effect<void, HarnessError>;
  readonly advance: (duration: Duration.Input) => Effect.Effect<void>;
  readonly close: Effect.Effect<void>;
}

/** Fails unless the newest payload's visible text equals `expected`. */
export const expectText = <Platform extends string, Payload>(
  harness: Harness<Platform, Payload>,
  expected: string,
): Effect.Effect<void, HarnessAssertionError> =>
  harness.text.pipe(
    Effect.flatMap((actual) =>
      actual === expected
        ? Effect.void
        : Effect.fail(assertionError("Rendered text did not match", expected, actual)),
    ),
  );

/** Fails unless exactly `count` messages were sent. */
export const expectSendCount = <Platform extends string, Payload>(
  harness: Harness<Platform, Payload>,
  count: number,
): Effect.Effect<void, HarnessAssertionError> =>
  harness.sent.pipe(
    Effect.flatMap((sent) =>
      sent.length === count
        ? Effect.void
        : Effect.fail(assertionError("Unexpected number of sent messages", count, sent.length)),
    ),
  );

/** Fails unless exactly `count` edits were made. */
export const expectEditCount = <Platform extends string, Payload>(
  harness: Harness<Platform, Payload>,
  count: number,
): Effect.Effect<void, HarnessAssertionError> =>
  harness.edits.pipe(
    Effect.flatMap((edits) =>
      edits.length === count
        ? Effect.void
        : Effect.fail(assertionError("Unexpected number of message edits", count, edits.length)),
    ),
  );

/** Fails unless the newest payload is ready. */
export const expectPayload = <Platform extends string, Payload>(
  harness: Harness<Platform, Payload>,
): Effect.Effect<Payload, HarnessAssertionError> =>
  harness.latest.pipe(
    Effect.filterOrFail(
      (payload): payload is Payload => payload !== undefined,
      () => assertionError("No platform payload was sent", "a payload", "no payload"),
    ),
  );

/** Encodes a descriptor for an assertion message. */
export const describeInteraction = (interaction: InteractionDescriptor): Schema.Json =>
  jsonOf(interaction);

/**
 * Gives a mounted target's fibers a chance to drain queued sends.
 *
 * The message target coalesces commits and drains them in a fiber. A harness
 * cannot wait on that fiber from outside the mount, so it yields a bounded
 * number of scheduler turns before asserting. The count is fixed, never timed,
 * so results do not depend on machine speed.
 */
export const settle = (turns = 32): Effect.Effect<void> =>
  Effect.gen(function* () {
    for (let index = 0; index < turns; index += 1) yield* Effect.yieldNow;
  });

/**
 * Yields until `condition` is true or the turn budget is spent.
 *
 * A fake platform send completes synchronously once the target's drain fiber
 * runs. This wait gives that fiber a bounded, machine-independent chance
 * without sleeping on the live clock.
 */
export const settleUntil = (
  condition: Effect.Effect<boolean>,
  turns = 1_000,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    for (let index = 0; index < turns; index += 1) {
      if (yield* condition) return;
      yield* Effect.yieldNow;
    }
  });
