# `@arona/store-conformance`

The contract tests every durable Arona session store must pass.

Arona resumes Discord and Slack messages by reading and writing
`MessageSession` records. A store that is "roughly right" loses an update under
concurrency, resurrects an expired session, or pages in a different order, and
the symptom is a button that answers the wrong interaction. This package turns
the store contract into executable checks so a new adapter (Redis, DynamoDB,
Prisma, another SQL dialect) proves the same behaviour as the in-memory reference
before it ships.

## Why a shared kit

- **One behavioural spec.** Compare-and-swap, bounded pagination, sweeping and
  leases are subtle. The kit exercises them once instead of copying assertions
  into every adapter.
- **Differential testing.** Random operation sequences run against the adapter
  and the in-memory store in lockstep. A divergence names the exact operation
  and the whole sequence.
- **Effect-native.** Every probe is an `Effect`; `it.effect` owns the scope, so
  a pool or connection closes even when the test fails. No promises, no manual
  `Scope.makeUnsafe`, no `any`.
- **Adapters stay small.** A store exports `open`-like constructors and one test
  file.

## Use it

```ts
// packages/store-redis/src/testing/conformance.test.ts
import { Effect } from "effect";
import { describeStoreConformance } from "@arona/store-conformance";
import { open, flush } from "../redis.ts";

describeStoreConformance("@arona/store-redis", {
  open: (clock) =>
    Effect.map(open({ url: process.env["REDIS_URL"]!, clock }), (store) => ({
      store,
      reset: flush,
    })),
  numRuns: 40,
});
```

`open` runs inside the test's scope. It receives the clock the property test
advances, so the adapter must call that function for every read of "now" rather
than `Date.now()`. `reset` clears durable state between property runs; when it is
omitted the kit reopens the store for each generated sequence, which keeps an
in-memory store correct without a delete-all operation.

The kit also exports the individual checks if a suite needs to run them against
an already-open store:

```ts
import { sessionStoreLifecycle, sessionStorePaging } from "@arona/store-conformance";
```

## The contract

All checks assume a strong store (`consistency: "strong"`). Timestamps are epoch
milliseconds, and every operation reads the injected clock at call time.

### Lifecycle

| Operation                      | Contract                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `create(session)`              | Inserts exactly once. A duplicate `id` fails with `SessionAlreadyExists`, never overwrites. Stored `createdAt`/`updatedAt`/`expiresAt` round-trip unchanged.                                                                                                                                                                                                                                                                                                                   |
| `get(id)`                      | Returns `Option.some(session)` or `Option.none()`; never throws for a missing id.                                                                                                                                                                                                                                                                                                                                                                                              |
| `update(id, version, fn)`      | Compare-and-swap on `version`. On success the next record comes from `@arona/core`'s `advanceSession`, so `version` grows by one and `updatedAt` becomes the clock value. A stale version fails with `SessionConflict`; a missing id with `SessionNotFound`; closed/expired records fail with `SessionClosed`/`SessionExpired`. Passing a `leaseOwner` adds `lease_owner = owner AND lease_until > now` to the guard and fails with `SessionLeaseLost` when the lease is gone. |
| `setState(id, version, state)` | Stores the encoded UI state without bumping `version` and returns the updated record.                                                                                                                                                                                                                                                                                                                                                                                          |
| `attachMessage(id, message)`   | Stores the platform message reference and returns the updated record. Re-attaching replaces the reference.                                                                                                                                                                                                                                                                                                                                                                     |
| `findByMessage(messageId)`     | Returns `Option<string>` for the first session whose `message.id` matches.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `close(id)`                    | Moves the record to `closed` and bumps `version`. Closing a closed record is a no-op; a missing id fails with `SessionNotFound`.                                                                                                                                                                                                                                                                                                                                               |

### Pagination and sweeping

| Operation             | Contract                                                                                                                                                                                        |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `listActive(options)` | Ascending id order, excluding `closed` and expired records. `limit` defaults to 100 and is capped at 1 000. A full page returns an opaque `cursor`; the last page omits it.                     |
| `sweep(now, options)` | Deletes only closed or expired records, ascending id order, at most `limit` per page, with the same cursor rule. Returns `{ removed, cursor? }`. Deletion must not materialise the whole table. |

### Leases

| Operation                 | Contract                                                                                                                                                                                                                   |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `acquire(id, owner, ttl)` | Takes the lease when it is free, expired, or already held by `owner`. Returns `true`, or `false` when another owner holds a live lease. Missing, closed or expired sessions fail with the tagged error instead of `false`. |
| `renew(id, owner, ttl)`   | Extends a live lease held by `owner`. Returns `false` for another owner; fails for a missing/closed/expired session or a lost lease.                                                                                       |
| `release(id, owner)`      | Clears the lease only when `owner` holds it. Idempotent.                                                                                                                                                                   |

### Differential equivalence

For every generated sequence of 0-50 operations the adapter must produce the
same observable outcome as `MemoryStore`:

- the same returned value (id, version, status, state, props, message id,
  expiry) or the same `Option`;
- the same success/failure and the same tagged error name.

The property test resets durable state, rewinds the clock to `1_000`, and emits
the failing operation plus the full sequence in the assertion message. `numRuns`
controls how many sequences run (60 by default) and `seed` makes a run
reproducible (42 by default).

## Adopting it

1. Add `@arona/store-conformance` as a dev dependency.
2. Write one `src/testing/conformance.test.ts` next to the adapter.
3. Point CI at a real service (the repository's PostgreSQL job sets
   `ARONA_TEST_POSTGRES_URL`) or skip the suite when the URL is absent.
4. Keep production traffic out of the test database: the kit deletes every
   session between runs.

The contract is intentionally narrower than the `MessageSessionStore` type. A
store may expose extra operations, but it must pass every check above before an
application can depend on it.
