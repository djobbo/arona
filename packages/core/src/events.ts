import { Effect, PubSub, Stream, type Scope } from "effect";

export interface EventBusOptions<A> {
  /** Buffer size for non-critical events. Defaults to 256. */
  readonly capacity?: number;
  /**
   * Critical events (interactions and user messages) are never dropped. They
   * use an unbounded bus, which is safe because their volume is user-driven.
   */
  readonly isCritical: (event: A) => boolean;
}

export interface EventBus<A> {
  /** One stream per subscriber, in per-lane order. */
  readonly events: Stream.Stream<A>;
  /** Routes an event to the critical or coalescing lane. */
  publish(event: A): Effect.Effect<void>;
}

/**
 * A two-lane event bus.
 *
 * The previous implementation used `PubSub.unbounded` for every gateway and
 * Slack event, so a slow subscriber could grow memory without bound. Critical
 * events keep that guarantee because losing an interaction is worse than
 * memory pressure; high-volume state dispatches use a sliding buffer that keeps
 * the newest events. The merge does not promise ordering between the two lanes;
 * each lane keeps its own order and interactions are handled before they are
 * published.
 */
export const makeEventBus = <A>(
  options: EventBusOptions<A>,
): Effect.Effect<EventBus<A>, never, Scope.Scope> =>
  Effect.gen(function* () {
    const capacity = Math.max(1, options.capacity ?? 256);
    const critical = yield* PubSub.unbounded<A>();
    const coalesced = yield* PubSub.sliding<A>(capacity);
    yield* Effect.addFinalizer(() => PubSub.shutdown(critical));
    yield* Effect.addFinalizer(() => PubSub.shutdown(coalesced));

    return {
      events: Stream.merge(Stream.fromPubSub(critical), Stream.fromPubSub(coalesced)),
      publish: (event) =>
        PubSub.publish(options.isCritical(event) ? critical : coalesced, event).pipe(Effect.asVoid),
    };
  });
