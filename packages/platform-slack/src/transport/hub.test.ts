import { Deferred, Duration, Effect, Option, Stream } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { makeEventHub } from "./hub";

const waitFor = (predicate: () => boolean): Effect.Effect<void> =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (predicate()) return;
      yield* Effect.sleep(Duration.millis(5));
    }
    return yield* Effect.die("condition was not met");
  });

describe("makeEventHub", () => {
  it.live("suspends a publisher when a bounded queue is full", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const hub = yield* makeEventHub<number>({ capacity: 1, overflow: "suspend" });
        const gate = yield* Deferred.make<void>();
        const written = yield* Deferred.make<void>();
        const received: Array<number> = [];

        yield* Effect.forkChild(
          hub.events.pipe(
            Stream.take(3),
            Stream.runForEach((value) =>
              Effect.gen(function* () {
                received.push(value);
                if (value === 1) yield* Deferred.await(gate);
              }),
            ),
          ),
        );
        yield* Effect.sleep(Duration.millis(20));

        yield* hub.publish(1);
        yield* waitFor(() => received.length === 1);

        yield* Effect.forkChild(
          hub
            .publish(2)
            .pipe(
              Effect.andThen(hub.publish(3)),
              Effect.andThen(Deferred.succeed(written, undefined)),
            ),
        );
        const blocked = yield* Effect.timeoutOption(Deferred.await(written), Duration.millis(20));
        expect(Option.isNone(blocked)).toBe(true);

        yield* Deferred.succeed(gate, undefined);
        yield* Deferred.await(written);
        expect(received).toEqual([1, 2, 3]);
      }),
    ),
  );

  it.live("slides the oldest value by default", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const hub = yield* makeEventHub<number>({ capacity: 1 });
        const gate = yield* Deferred.make<void>();
        const received: Array<number> = [];

        yield* Effect.forkChild(
          hub.events.pipe(
            Stream.take(2),
            Stream.runForEach((value) =>
              Effect.gen(function* () {
                received.push(value);
                if (value === 1) yield* Deferred.await(gate);
              }),
            ),
          ),
        );
        yield* Effect.sleep(Duration.millis(20));

        yield* hub.publish(1);
        yield* waitFor(() => received.length === 1);
        yield* hub.publish(2);
        yield* hub.publish(3);
        yield* Deferred.succeed(gate, undefined);

        yield* waitFor(() => received.length === 2);
        expect(received).toEqual([1, 3]);
      }),
    ),
  );
});
