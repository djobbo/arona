import { Effect, Queue, Ref, Stream, type Scope } from "effect";

/** A fan-out hub whose subscribers terminate when the hub ends. */
export interface EventHub<A> {
  readonly events: Stream.Stream<A>;
  publish(event: A): Effect.Effect<void>;
  /** Shuts down every subscriber queue. */
  readonly end: Effect.Effect<void>;
}

/**
 * Creates a subscriber hub.
 *
 * Each subscriber gets its own queue, so a slow consumer cannot grow the
 * shared buffer. `capacity` is `Infinity` for critical events. A finite queue
 * either slides and keeps the newest values or suspends the publisher, which
 * propagates backpressure to the transport instead of dropping an event.
 */
export const makeEventHub = <A>(options: {
  readonly capacity?: number | undefined;
  readonly overflow?: "sliding" | "suspend" | undefined;
}): Effect.Effect<EventHub<A>, never, Scope.Scope> =>
  Effect.gen(function* () {
    const capacity = options.capacity ?? 256;
    const subscribers = yield* Ref.make<ReadonlySet<Queue.Queue<A>>>(new Set());
    const makeQueue = (): Effect.Effect<Queue.Queue<A>> =>
      capacity === Number.POSITIVE_INFINITY
        ? Queue.unbounded<A>()
        : options.overflow === "suspend"
          ? Queue.bounded<A>(capacity)
          : Queue.sliding<A>(capacity);

    return {
      events: Stream.unwrap(
        Effect.gen(function* () {
          const queue = yield* makeQueue();
          yield* Ref.update(subscribers, (current) => new Set(current).add(queue));
          yield* Effect.addFinalizer(() =>
            Ref.update(subscribers, (current) => {
              const next = new Set(current);
              next.delete(queue);
              return next;
            }).pipe(
              // Shutting the queue down also resumes a publisher suspended on a
              // full bounded queue; otherwise a stopped subscriber deadlocks the
              // socket reader forever.
              Effect.andThen(Queue.shutdown(queue)),
            ),
          );
          return Stream.fromQueue(queue);
        }),
      ),
      publish: (event) =>
        Ref.get(subscribers).pipe(
          Effect.flatMap((current) =>
            Effect.forEach(current, (queue) => Queue.offer(queue, event), { discard: true }),
          ),
        ),
      end: Effect.gen(function* () {
        const current = yield* Ref.getAndSet(subscribers, new Set());
        yield* Effect.forEach(current, (queue) => Queue.shutdown(queue), { discard: true });
      }),
    };
  });
