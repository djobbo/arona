import { Deferred, Effect, Fiber, Queue, Stream } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { makeEventBus } from "./events";

interface Event {
  readonly kind: "critical" | "normal";
  readonly n: number;
}

const normal = (n: number): Event => ({ kind: "normal", n });
const critical = (n: number): Event => ({ kind: "critical", n });

describe("event bus", () => {
  it("coalesces high-volume events but never drops a critical one", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const bus = yield* makeEventBus<Event>({
            capacity: 1,
            isCritical: (event) => event.kind === "critical",
          });
          const queue = yield* Queue.unbounded<Event>();
          const pulled = yield* Deferred.make<void>();
          const gate = yield* Deferred.make<void>();

          const subscriber = yield* bus.events.pipe(
            Stream.runForEach((event) =>
              Deferred.succeed(pulled, undefined).pipe(
                Effect.andThen(Deferred.await(gate)),
                Effect.andThen(Queue.offer(queue, event)),
              ),
            ),
            Effect.forkScoped,
          );
          yield* Effect.yieldNow;

          // Wait until the subscriber has pulled the first event and is blocked,
          // so the coalescing lane is genuinely full for the next publishes.
          yield* bus.publish(normal(1));
          yield* Deferred.await(pulled);

          yield* bus.publish(normal(2));
          yield* bus.publish(normal(3));
          yield* bus.publish(critical(4));
          yield* bus.publish(critical(5));

          yield* Deferred.succeed(gate, undefined);

          const received: Event[] = [];
          for (let index = 0; index < 4; index += 1) {
            received.push(yield* Queue.take(queue));
          }
          yield* Fiber.interrupt(subscriber);

          expect(received.map((event) => event.n).sort((a, b) => a - b)).toEqual([1, 3, 4, 5]);
        }),
      ),
    ));
});
