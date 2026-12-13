import { Deferred, Duration, Effect, Exit, Fiber, Ref } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { makeSingleFlight } from "./single-flight";

const waitFor = (check: Effect.Effect<boolean>): Effect.Effect<void> =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (yield* check) return;
      yield* Effect.sleep(Duration.millis(2));
    }
    throw new Error("condition was not met");
  });

describe("makeSingleFlight", () => {
  it("runs concurrent work for one key once and shares the result", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const flight = yield* makeSingleFlight<string, number, never>({
          capacity: 10,
          timeToLive: Duration.minutes(1),
          now: () => 0,
        });
        const started = yield* Ref.make(0);
        const gate = yield* Deferred.make<void>();
        const work = Effect.gen(function* () {
          yield* Ref.update(started, (current) => current + 1);
          yield* Deferred.await(gate);
          return 42;
        });

        const first = yield* Effect.forkChild(flight.run("key", work));
        yield* waitFor(Ref.get(started).pipe(Effect.map((count) => count === 1)));
        const second = yield* Effect.forkChild(flight.run("key", work));
        yield* Effect.sleep(Duration.millis(5));

        expect(yield* Ref.get(started)).toBe(1);
        yield* Deferred.succeed(gate, undefined);

        expect(yield* Fiber.join(first)).toBe(42);
        expect(yield* Fiber.join(second)).toBe(42);
      }),
    ));

  it("reuses a successful result until the TTL expires", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        let clock = 0;
        const flight = yield* makeSingleFlight<string, number, never>({
          capacity: 10,
          timeToLive: Duration.millis(1_000),
          now: () => clock,
        });
        const runs = yield* Ref.make(0);
        const work = Ref.updateAndGet(runs, (current) => current + 1);

        expect(yield* flight.run("key", work)).toBe(1);
        expect(yield* flight.run("key", work)).toBe(1);

        clock = 1_001;
        expect(yield* flight.run("key", work)).toBe(2);
      }),
    ));

  it("shares a failure with waiters and does not cache it", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const flight = yield* makeSingleFlight<string, number, string>({
          capacity: 10,
          timeToLive: Duration.minutes(1),
          now: () => 0,
        });
        const gate = yield* Deferred.make<void>();
        const first = yield* Effect.forkChild(
          Effect.exit(
            flight.run(
              "key",
              Effect.gen(function* () {
                yield* Deferred.await(gate);
                return yield* Effect.fail("boom");
              }),
            ),
          ),
        );
        yield* Effect.sleep(Duration.millis(2));
        const second = yield* Effect.forkChild(
          Effect.exit(
            flight.run(
              "key",
              Effect.gen(function* () {
                yield* Deferred.await(gate);
                return 7;
              }),
            ),
          ),
        );
        yield* Effect.sleep(Duration.millis(2));
        yield* Deferred.succeed(gate, undefined);

        expect(Exit.isFailure(yield* Fiber.join(first))).toBe(true);
        expect(Exit.isFailure(yield* Fiber.join(second))).toBe(true);

        // The failed key was removed, so a later caller runs again.
        expect(yield* flight.run("key", Effect.succeed(9))).toBe(9);
      }),
    ));

  it("settles a pending entry when its leader is interrupted", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const flight = yield* makeSingleFlight<string, number, never>({
          capacity: 10,
          timeToLive: Duration.minutes(1),
          now: () => 0,
        });
        const started = yield* Deferred.make<void>();
        const leader = yield* Effect.forkChild(
          flight.run(
            "key",
            Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never), Effect.as(1)),
          ),
        );
        yield* Deferred.await(started);
        expect(yield* flight.size).toBe(1);

        yield* Fiber.interrupt(leader);

        expect(yield* flight.size).toBe(0);
        expect(yield* flight.run("key", Effect.succeed(2))).toBe(2);
      }),
    ));

  it("evicts completed entries by capacity and forgets keys on demand", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const flight = yield* makeSingleFlight<string, number, never>({
          capacity: 1,
          timeToLive: Duration.minutes(1),
          now: () => 0,
        });
        const runs = yield* Ref.make(0);
        const work = Ref.updateAndGet(runs, (current) => current + 1);

        expect(yield* flight.run("a", work)).toBe(1);
        expect(yield* flight.run("b", work)).toBe(2);
        // "a" was evicted when "b" arrived.
        expect(yield* flight.run("a", work)).toBe(3);

        yield* flight.forget("a");
        expect(yield* Ref.get(runs)).toBe(3);
        expect(yield* flight.run("a", work)).toBe(4);
        expect(yield* flight.size).toBe(1);
      }),
    ));
});
