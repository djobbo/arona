import { Clock, Deferred, Duration, Effect, Exit, Option, Ref } from "effect";

/** How completed entries are bounded in a `SingleFlight` cache. */
export interface SingleFlightOptions {
  /** Maximum resident entries. Pending entries are never evicted. */
  readonly capacity: number;
  /** How long a successful result is reused before the next caller re-runs. */
  readonly timeToLive: Duration.Input;
  /** Injectable clock, primarily for tests. Defaults to Effect's `Clock`. */
  readonly now?: (() => number) | undefined;
}

interface Pending<A, E> {
  readonly _tag: "pending";
  readonly deferred: Deferred.Deferred<A, E>;
  readonly expiresAt: number;
}

interface Completed<A> {
  readonly _tag: "completed";
  readonly value: A;
  readonly expiresAt: number;
}

type Entry<A, E> = Pending<A, E> | Completed<A>;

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

const retired = <A, E>(entry: Entry<A, E>, now: number): boolean => entry.expiresAt <= now;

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
  const entries = yield* Ref.make(new Map<K, Entry<A, E>>());

  const fresh = (map: Map<K, Entry<A, E>>, at: number): Map<K, Entry<A, E>> => {
    const next = new Map<K, Entry<A, E>>();
    for (const [key, entry] of map) {
      if (!retired(entry, at)) next.set(key, entry);
    }
    return next;
  };

  const evict = (map: Map<K, Entry<A, E>>): Map<K, Entry<A, E>> => {
    let next = map;
    // Drop completed entries oldest-first; pending work keeps its slot so a
    // second caller still coalesces instead of starting duplicate work.
    for (const [key, entry] of next) {
      if (next.size <= capacity) break;
      if (entry._tag === "completed") {
        next = new Map(next);
        next.delete(key);
      }
    }
    return next;
  };

  const remember = (key: K, value: A): Effect.Effect<void> =>
    Effect.gen(function* () {
      const at = yield* readNow;
      yield* Ref.update(entries, (map) => {
        const next = new Map(fresh(map, at));
        next.delete(key);
        next.set(key, { _tag: "completed", value, expiresAt: at + ttl });
        return evict(next);
      });
    });

  const forget = (key: K): Effect.Effect<void> =>
    Ref.update(entries, (map) => {
      if (!map.has(key)) return map;
      const next = new Map(map);
      next.delete(key);
      return next;
    });

  const awaitEntry = <X>(entry: Entry<X, E>): Effect.Effect<X, E> =>
    entry._tag === "completed" ? Effect.succeed(entry.value) : Deferred.await(entry.deferred);

  const run = <R>(key: K, work: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.gen(function* () {
      const at = yield* readNow;
      const existing = (yield* Ref.get(entries)).get(key);
      if (existing !== undefined && !retired(existing, at)) {
        return yield* awaitEntry(existing);
      }

      const deferred = yield* Deferred.make<A, E>();
      const pending: Pending<A, E> = { _tag: "pending", deferred, expiresAt: at + ttl };
      const claimed = yield* Ref.modify(entries, (map) => {
        const current = map.get(key);
        if (current !== undefined && !retired(current, at)) {
          return [Option.some(current), map];
        }
        const next = new Map(fresh(map, at));
        next.delete(key);
        next.set(key, pending);
        return [Option.none<Entry<A, E>>(), evict(next)];
      });

      if (Option.isSome(claimed)) {
        return yield* awaitEntry(claimed.value);
      }

      const exit = yield* Effect.exit(work);
      if (Exit.isFailure(exit)) {
        yield* Ref.update(entries, (map) => {
          if (map.get(key) !== pending) return map;
          const next = new Map(map);
          next.delete(key);
          return next;
        });
      } else {
        yield* remember(key, exit.value);
      }
      yield* Deferred.done(deferred, exit);
      return yield* exit;
    });

  return {
    run,
    forget,
    get size() {
      return Ref.get(entries).pipe(Effect.map((map) => map.size));
    },
  };
});
