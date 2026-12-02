import { Clock, Duration, Effect, Exit, Option, Ref } from "effect";
import { SecureRandom } from "effect/crypto";
import { interactionMachine, transitionOrThrow, type InteractionState } from "../state-machine";
import {
  MessageSessionStore,
  SessionAlreadyExists,
  SessionClosed,
  SessionConflict,
  SessionExpired,
  SessionLeaseLost,
  SessionNotFound,
  SessionStoreError,
  SessionStoreInconsistent,
  asStrongStore,
  type MessageSessionStoreShape,
  type StrongMessageSessionStore,
} from "./schema";

type LeaseFailure =
  | SessionLeaseLost
  | SessionStoreError
  | SessionNotFound
  | SessionClosed
  | SessionExpired
  | SessionConflict
  | SessionAlreadyExists
  | SessionStoreInconsistent;

/**
 * Holds a session's writer lease for the duration of `use`.
 *
 * The lease renews on a schedule. Each renewal is recorded before the next
 * wait, so a lost lease is visible to `use` while it is still running. A store
 * error does not stop the renewal loop: the lease is only reported lost once a
 * renewal has failed for longer than its TTL, so one transient failure does not
 * abort healthy work and a persistent failure cannot hide behind a stale
 * `lost` flag. `update` also checks the owner inside the store, in the same
 * transaction as the version.
 */
export const withLeaseOn = <A, E, R>(
  store: StrongMessageSessionStore,
  options: {
    readonly sessionId: string;
    readonly leaseTtlMs: number;
    readonly use: (lease: {
      readonly owner: string;
      /** `true` after a renewal reported that this owner no longer holds the lease. */
      readonly lost: Effect.Effect<boolean>;
      readonly update: MessageSessionStoreShape["update"];
    }) => Effect.Effect<A, E, R>;
  },
): Effect.Effect<Option.Option<A>, E | LeaseFailure, R> =>
  Effect.gen(function* () {
    const owner = SecureRandom.uuidV4Unsafe();
    const acquired = yield* store.acquire(options.sessionId, owner, options.leaseTtlMs);
    if (!acquired) return Option.none<A>();

    const leaseLost = yield* Ref.make(false);
    const value = yield* Effect.scoped(
      Effect.gen(function* () {
        const interval = Math.max(100, options.leaseTtlMs / 2);
        const renewals = Effect.gen(function* () {
          let renewedAt = yield* Clock.currentTimeMillis;
          while (true) {
            const renewal = yield* Effect.exit(
              store.renew(options.sessionId, owner, options.leaseTtlMs),
            );
            const now = yield* Clock.currentTimeMillis;

            if (Exit.isFailure(renewal)) {
              yield* Effect.logWarning("Session lease renewal failed", renewal.cause);
              if (now - renewedAt >= options.leaseTtlMs) {
                yield* Ref.set(leaseLost, true);
                return;
              }
            } else if (!renewal.value) {
              yield* Ref.set(leaseLost, true);
              return;
            } else {
              renewedAt = now;
              yield* Ref.set(leaseLost, false);
            }

            yield* Effect.sleep(Duration.millis(interval));
          }
        });

        yield* renewals.pipe(Effect.forkScoped);
        return yield* options.use({
          owner,
          lost: Ref.get(leaseLost),
          update: (id, expectedVersion, update, leaseOwner) =>
            store.update(id, expectedVersion, update, leaseOwner ?? owner),
        });
      }),
    ).pipe(
      Effect.ensuring(
        store
          .release(options.sessionId, owner)
          .pipe(Effect.catchCause((cause) => Effect.logWarning("Session lease release", cause))),
      ),
    );
    return Option.some(value);
  });

/** How long a busy interaction waits for the current writer by default. */
export const DEFAULT_INTERACTION_WINDOW_MS = 1_000;
/** How often a waiting interaction retries the lease by default. */
export const DEFAULT_INTERACTION_RETRY_MS = 50;

/**
 * Acquires a lease within a bounded window instead of dropping the first miss.
 *
 * A chat interaction can arrive while another process is committing the same
 * session. The old behaviour returned `Option.none` immediately, so the press
 * was lost even though the lease would have been free a few milliseconds later.
 * This keeps the interaction in the `interactionMachine` waiting state until
 * the deadline, then gives up explicitly.
 */
export const withLeaseWithin = <A, E, R>(
  store: StrongMessageSessionStore,
  options: {
    readonly sessionId: string;
    readonly leaseTtlMs: number;
    /** Total time an interaction may wait. Defaults to 1000 ms. */
    readonly windowMs?: number | undefined;
    /** Delay between attempts. Defaults to 50 ms. */
    readonly retryDelayMs?: number | undefined;
    readonly use: (lease: {
      readonly owner: string;
      readonly lost: Effect.Effect<boolean>;
      readonly update: MessageSessionStoreShape["update"];
    }) => Effect.Effect<A, E, R>;
  },
): Effect.Effect<Option.Option<A>, E | LeaseFailure, R> =>
  Effect.gen(function* () {
    const windowMs = Math.max(0, options.windowMs ?? DEFAULT_INTERACTION_WINDOW_MS);
    const retryDelayMs = Math.max(1, options.retryDelayMs ?? DEFAULT_INTERACTION_RETRY_MS);
    const deadline = (yield* Clock.currentTimeMillis) + windowMs;
    const phase: InteractionState = transitionOrThrow(interactionMachine, "idle", "arrive");

    while (true) {
      const claimed = yield* withLeaseOn(store, {
        sessionId: options.sessionId,
        leaseTtlMs: options.leaseTtlMs,
        use: options.use,
      });
      if (Option.isSome(claimed)) {
        transitionOrThrow(interactionMachine, phase, "start");
        return claimed;
      }

      const now = yield* Clock.currentTimeMillis;
      if (now >= deadline) {
        transitionOrThrow(interactionMachine, phase, "expire");
        return Option.none<A>();
      }
      yield* Effect.sleep(Duration.millis(Math.min(retryDelayMs, deadline - now)));
    }
  });

/** Holds a session's writer lease, reading `MessageSessionStore` from context. */
export const withLease = <A, E, R>(options: {
  readonly sessionId: string;
  readonly leaseTtlMs: number;
  readonly use: (lease: {
    readonly owner: string;
    readonly lost: Effect.Effect<boolean>;
    readonly update: MessageSessionStoreShape["update"];
  }) => Effect.Effect<A, E, R>;
}): Effect.Effect<Option.Option<A>, E | LeaseFailure, R | MessageSessionStore> =>
  Effect.gen(function* () {
    const store = yield* asStrongStore(yield* MessageSessionStore);
    return yield* withLeaseOn(store, options);
  });

/** Explicit-store form kept for callers that already hold a store value. */
export const withSessionLease = <A, E, R>(options: {
  readonly store: StrongMessageSessionStore;
  readonly sessionId: string;
  readonly leaseTtlMs: number;
  readonly use: (lease: {
    readonly owner: string;
    /** `true` after a renewal reported that this owner no longer holds the lease. */
    readonly lost: Effect.Effect<boolean>;
    readonly update: MessageSessionStoreShape["update"];
  }) => Effect.Effect<A, E, R>;
}): Effect.Effect<Option.Option<A>, E | LeaseFailure, R> =>
  withLeaseOn(options.store, {
    sessionId: options.sessionId,
    leaseTtlMs: options.leaseTtlMs,
    use: options.use,
  });
