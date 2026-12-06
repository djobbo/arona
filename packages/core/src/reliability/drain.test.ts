import { Clock, Deferred, Duration, Effect, Exit, Fiber, Option, Ref } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { DrainClosed, makeDrain } from "./drain";

describe("makeDrain", () => {
  it("waits for tracked work before finishing the drain", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const drain = yield* makeDrain({ timeout: Duration.seconds(5) });
        const gate = yield* Deferred.make<void>();
        const finished = yield* Ref.make(0);
        const tracked = yield* Effect.forkChild(
          drain.track(
            Effect.gen(function* () {
              yield* Deferred.await(gate);
              yield* Ref.update(finished, (value) => value + 1);
            }),
          ),
        );
        yield* Effect.sleep(Duration.millis(2));
        expect(yield* drain.inFlight).toBe(1);

        const draining = yield* Effect.forkChild(drain.drain);
        yield* Effect.sleep(Duration.millis(2));
        expect(yield* drain.closed).toBe(true);
        // Work still in flight, so drain has not completed yet.
        expect(
          Option.isNone(
            yield* Fiber.await(draining).pipe(Effect.timeoutOption(Duration.millis(10))),
          ),
        ).toBe(true);

        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(tracked);
        yield* Fiber.join(draining);

        expect(yield* Ref.get(finished)).toBe(1);
        expect(yield* drain.inFlight).toBe(0);
      }),
    ));

  it("refuses new work once the drain starts", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const drain = yield* makeDrain({ timeout: Duration.seconds(1) });
        yield* drain.drain;

        const exit = yield* Effect.exit(drain.track(Effect.succeed(1)));
        expect(Exit.isFailure(exit)).toBe(true);
        const error = Exit.findErrorOption(exit);
        expect(Option.isSome(error)).toBe(true);
        if (Option.isSome(error)) {
          expect(error.value).toBeInstanceOf(DrainClosed);
        }
      }),
    ));

  it("returns after the timeout without stopping the work", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const drain = yield* makeDrain({ timeout: Duration.millis(10) });
        const gate = yield* Deferred.make<void>();
        const completed = yield* Ref.make(0);
        const tracked = yield* Effect.forkChild(
          drain.track(
            Effect.gen(function* () {
              yield* Deferred.await(gate);
              yield* Ref.update(completed, (value) => value + 1);
            }),
          ),
        );
        yield* Effect.sleep(Duration.millis(2));

        const started = yield* Clock.currentTimeMillis;
        yield* drain.drain;
        expect((yield* Clock.currentTimeMillis) - started).toBeLessThan(500);

        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(tracked);
        expect(yield* Ref.get(completed)).toBe(1);
      }),
    ));
});
