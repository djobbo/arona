import { Context, Duration, Effect, Layer, Ref } from "effect";
import { TestClock } from "effect/testing";
import { Recorder, TimelineEventInput } from "./recorder";

/**
 * A mutable clock for code that needs a synchronous `() => number`.
 *
 * Session stores take a clock function, while the renderer reads Effect's
 * `Clock`. This service keeps both views on one value, so a test can move time
 * explicitly and see session expiry and store timestamps agree.
 */
export class FakeClock extends Context.Service<
  FakeClock,
  {
    readonly now: Effect.Effect<number>;
    /** A synchronous view for store constructors. */
    readonly current: () => number;
    readonly advance: (millis: number) => Effect.Effect<void>;
    readonly set: (millis: number) => Effect.Effect<void>;
  }
>()("@arona/testing/FakeClock") {
  static readonly layer = (start = 0): Layer.Layer<FakeClock> =>
    Layer.effect(
      FakeClock,
      Effect.gen(function* () {
        const time = yield* Ref.make(start);
        return {
          now: Ref.get(time),
          current: () => Ref.getUnsafe(time),
          advance: (millis) => Ref.update(time, (current) => current + millis),
          set: (millis) => Ref.set(time, millis),
        };
      }),
    );
}

const millisOf = (duration: Duration.Input): number => Duration.toMillis(duration);

/** Advances a `TestClock` and records the step on the session timeline. */
export const advanceClock = (duration: Duration.Input): Effect.Effect<void, never, Recorder> =>
  Effect.gen(function* () {
    const recorder = yield* Recorder;
    yield* TestClock.adjust(duration);
    yield* recorder.record(TimelineEventInput.Clock({ advancedBy: millisOf(duration) }));
  });

/** Advances a `TestClock` and records the step on a caller-owned recorder. */
export const advanceHarnessClock = (
  recorder: Recorder["Service"],
  duration: Duration.Input,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    yield* TestClock.adjust(duration);
    yield* recorder.record(TimelineEventInput.Clock({ advancedBy: millisOf(duration) }));
  });
