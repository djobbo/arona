import { Deferred, Duration, Effect, Exit, Fiber, Option, Ref } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { GateOverflow, makeGate } from "./backpressure";

const waitFor = (check: Effect.Effect<boolean>): Effect.Effect<void> =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (yield* check) return;
      yield* Effect.sleep(Duration.millis(2));
    }
    throw new Error("condition was not met");
  });

describe("makeGate", () => {
  it("bounds concurrency and rejects work beyond capacity", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const gate = yield* makeGate({ concurrency: 2, capacity: 3 });
        const running = yield* Ref.make(0);
        const peak = yield* Ref.make(0);
        const release = yield* Deferred.make<void>();
        const work = Effect.gen(function* () {
          const current = yield* Ref.updateAndGet(running, (value) => value + 1);
          yield* Ref.update(peak, (value) => Math.max(value, current));
          yield* Deferred.await(release);
          yield* Ref.update(running, (value) => value - 1);
        });

        const first = yield* Effect.forkChild(gate.run(work));
        const second = yield* Effect.forkChild(gate.run(work));
        yield* waitFor(Ref.get(running).pipe(Effect.map((value) => value === 2)));
        const third = yield* Effect.forkChild(gate.run(work));
        yield* waitFor(gate.inFlight.pipe(Effect.map((value) => value === 3)));

        const overflow = yield* Effect.exit(gate.run(work));
        expect(Exit.isFailure(overflow)).toBe(true);
        const error = Exit.findErrorOption(overflow);
        expect(Option.isSome(error)).toBe(true);
        if (Option.isSome(error)) expect(error.value).toBeInstanceOf(GateOverflow);

        yield* Deferred.succeed(release, undefined);
        yield* Effect.forEach([first, second, third], (fiber) => Fiber.join(fiber), {
          discard: true,
        });

        expect(yield* Ref.get(peak)).toBe(2);
        expect(yield* gate.inFlight).toBe(0);
      }),
    ));

  it("runs queued work after a permit is released", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const gate = yield* makeGate({ concurrency: 1, capacity: 2 });
        const order = yield* Ref.make<ReadonlyArray<string>>([]);
        const release = yield* Deferred.make<void>();
        const first = yield* Effect.forkChild(
          gate.run(
            Effect.gen(function* () {
              yield* Ref.update(order, (values) => [...values, "first"]);
              yield* Deferred.await(release);
            }),
          ),
        );
        yield* waitFor(gate.inFlight.pipe(Effect.map((value) => value === 1)));
        const second = yield* Effect.forkChild(
          gate.run(Ref.update(order, (values) => [...values, "second"])),
        );
        yield* waitFor(gate.inFlight.pipe(Effect.map((value) => value === 2)));

        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(first);
        yield* Fiber.join(second);

        expect(yield* Ref.get(order)).toEqual(["first", "second"]);
      }),
    ));
});
