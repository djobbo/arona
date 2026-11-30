import { Clock, Duration, Effect, Exit, Option, Ref } from "effect";
import { SecureRandom } from "effect/crypto";
import {
  SessionAlreadyExists,
  SessionClosed,
  SessionConflict,
  SessionExpired,
  SessionLeaseLost,
  SessionNotFound,
  SessionStoreError,
  type MessageSessionStoreShape,
} from "./schema";

type LeaseFailure =
  | SessionLeaseLost
  | SessionStoreError
  | SessionNotFound
  | SessionClosed
  | SessionExpired
  | SessionConflict
  | SessionAlreadyExists;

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
export const withSessionLease = <A, E, R>(options: {
  readonly store: MessageSessionStoreShape;
  readonly sessionId: string;
  readonly leaseTtlMs: number;
  readonly use: (lease: {
    readonly owner: string;
    /** `true` after a renewal reported that this owner no longer holds the lease. */
    readonly lost: Effect.Effect<boolean>;
    readonly update: MessageSessionStoreShape["update"];
  }) => Effect.Effect<A, E, R>;
}): Effect.Effect<Option.Option<A>, E | LeaseFailure, R> =>
  Effect.gen(function* () {
    const owner = SecureRandom.uuidV4Unsafe();
    const acquired = yield* options.store.acquire(options.sessionId, owner, options.leaseTtlMs);
    if (!acquired) return Option.none<A>();

    const leaseLost = yield* Ref.make(false);
    const value = yield* Effect.scoped(
      Effect.gen(function* () {
        const interval = Math.max(100, options.leaseTtlMs / 2);
        const renewals = Effect.gen(function* () {
          let renewedAt = yield* Clock.currentTimeMillis;
          while (true) {
            const renewal = yield* Effect.exit(
              options.store.renew(options.sessionId, owner, options.leaseTtlMs),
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
            options.store.update(id, expectedVersion, update, leaseOwner ?? owner),
        });
      }),
    ).pipe(
      Effect.ensuring(
        options.store
          .release(options.sessionId, owner)
          .pipe(Effect.catchCause((cause) => Effect.logWarning("Session lease release", cause))),
      ),
    );
    return Option.some(value);
  });
