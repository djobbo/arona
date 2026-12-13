import { Clock, Deferred, Duration, Effect, Exit, HashMap, Option, Ref } from "effect";

/** How completed entries are bounded in a `SingleFlight` cache. */
export interface SingleFlightOptions {
  /** Maximum resident entries. Pending entries are never evicted. */
  readonly capacity: number;
  /** How long a successful result is reused before the next caller re-runs. */
  readonly timeToLive: Duration.Input;
  /** Injectable clock, primarily for tests. Defaults to Effect's `Clock`. */
  readonly now?: (() => number) | undefined;
}

/** A bounded, time-limited dedupe/coalescing cache. */
export interface SingleFlight<K, A, E> {
  /**
   * Runs `work` once per live key. A concurrent caller waits for the first
   * result instead of running the work again; a completed result is reused
   * until its TTL expires. Failures are shared with waiters and are not cached.
   */
  readonly run: <R>(key: K, work: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  /** Drops a key, for example after a graceful shutdown. */
  readonly forget: (key: K) => Effect.Effect<void>;
  /** The resident entry count, including in-flight work. */
  readonly size: Effect.Effect<number>;
}

interface Cached<A> {
  readonly value: A;
  readonly expiresAt: number;
}

/**
 * In-flight work and completed results live in separate maps, so a pending
 * caller never has to inspect a union to find its answer.
 */
interface State<K, A, E> {
  readonly pending: HashMap.HashMap<K, Deferred.Deferred<A, E>>;
  readonly cached: HashMap.HashMap<K, Cached<A>>;
}

const emptyState = <K, A, E>(): State<K, A, E> => ({
  pending: HashMap.empty<K, Deferred.Deferred<A, E>>(),
  cached: HashMap.empty<K, Cached<A>>(),
});

const liveValue = <A>(cached: Cached<A>, now: number): Option.Option<A> =>
  cached.expiresAt > now ? Option.some(cached.value) : Option.none();

/** Drops completed results whose TTL has elapsed. Pending work is untouched. */
const prune = <K, A, E>(state: State<K, A, E>, now: number): State<K, A, E> => ({
  pending: state.pending,
  cached: HashMap.filter(state.cached, (cached) => cached.expiresAt > now),
});

/**
 * Drops completed results oldest-first until the cache fits its capacity.
 * Pending work keeps its slot so a second caller still coalesces instead of
 * starting duplicate work.
 */
const bounded = <K, A, E>(state: State<K, A, E>, capacity: number): State<K, A, E> => {
  let current = state;
  while (HashMap.size(current.pending) + HashMap.size(current.cached) > capacity) {
    const oldest = HashMap.reduce(
      current.cached,
      Option.none<readonly [K, number]>(),
      (found, cached, key) =>
        Option.match(found, {
          onNone: () => Option.some([key, cached.expiresAt] as const),
          onSome: ([, expiresAt]) =>
            cached.expiresAt < expiresAt ? Option.some([key, cached.expiresAt] as const) : found,
        }),
    );
    if (Option.isNone(oldest)) return current;
    current = { ...current, cached: HashMap.remove(current.cached, oldest.value[0]) };
  }
  return current;
};

/**
 * Builds the bounded single-flight cache used for interaction dedupe and
 * idempotent provider calls.
 *
 * The cache is deliberately in-memory: it deduplicates delivery within one
 * process. A durable idempotency ledger belongs in the store that owns the
 * effect, not here.
 */
export const makeSingleFlight = Effect.fnUntraced(function* <K, A, E>(
  options: SingleFlightOptions,
): Effect.fn.Return<SingleFlight<K, A, E>> {
  const capacity = Math.max(1, Math.floor(options.capacity));
  const ttl = Math.max(0, Duration.toMillis(options.timeToLive));
  const readNow: Effect.Effect<number> =
    options.now === undefined ? Clock.currentTimeMillis : Effect.sync(options.now);
  const state = yield* Ref.make<State<K, A, E>>(emptyState());

  const forget = (key: K): Effect.Effect<void> =>
    Ref.update(state, (current) => ({
      pending: HashMap.remove(current.pending, key),
      cached: HashMap.remove(current.cached, key),
    }));

  const run = <R>(key: K, work: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.gen(function* () {
      const now = yield* readNow;
      const deferred = yield* Deferred.make<A, E>();

      const immediate = yield* Ref.modify(
        state,
        (current): readonly [Option.Option<Effect.Effect<A, E, R>>, State<K, A, E>] => {
          const ready = Option.flatMap(HashMap.get(current.cached, key), (cached) =>
            liveValue(cached, now),
          );
          if (Option.isSome(ready)) {
            return [Option.some(Effect.succeed(ready.value)), current];
          }
          const waiting = HashMap.get(current.pending, key);
          if (Option.isSome(waiting)) {
            return [Option.some(Deferred.await(waiting.value)), current];
          }
          const claimed = bounded(
            prune(
              {
                pending: HashMap.set(current.pending, key, deferred),
                cached: current.cached,
              },
              now,
            ),
            capacity,
          );
          return [Option.none<Effect.Effect<A, E, R>>(), claimed];
        },
      );
      if (Option.isSome(immediate)) return yield* immediate.value;

      const settle = (exit: Exit.Exit<A, E>): Effect.Effect<void> =>
        Ref.update(state, (current) => {
          const mine = HashMap.get(current.pending, key).pipe(
            Option.exists((pending) => pending === deferred),
          );
          if (!mine) return current;
          const pending = HashMap.remove(current.pending, key);
          if (Exit.isFailure(exit)) return { ...current, pending };
          return bounded(
            {
              pending,
              cached: HashMap.set(current.cached, key, {
                value: exit.value,
                expiresAt: now + ttl,
              }),
            },
            capacity,
          );
        }).pipe(
          Effect.andThen(Deferred.done(deferred, exit)),
          // A cancelled request must settle its pending entry; otherwise every
          // later caller for this key waits on a deferred nobody will complete.
          Effect.uninterruptible,
        );

      const exit = yield* work.pipe(Effect.onExit(settle), Effect.exit);
      return yield* exit;
    });

  return {
    forget,
    run,
    get size() {
      return Ref.get(state).pipe(
        Effect.map((current) => HashMap.size(current.pending) + HashMap.size(current.cached)),
      );
    },
  };
});
