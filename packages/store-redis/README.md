# @arona/store-redis

A durable `MessageSessionStore` for Arona backed by Redis.

Arona renders one interactive Discord or Slack message per session. To resume
that message from a cold process, the store has to survive restarts and has to
let exactly one writer advance a session at a time. Redis gives you a shared,
low-latency place to keep that state; this package supplies the atomic
compare-and-set and writer lease that make concurrent workers safe.

```sh
vp add @arona/store-redis
```

The package does **not** depend on node-redis, ioredis or Upstash. It talks to a
five-method `RedisLike` interface, so you keep the client you already run and
Arona stays free of a driver version.

## Connect a client

### node-redis

```ts
import { RedisCommandError, layer, type RedisLike } from "@arona/store-redis";
import { Effect, Layer, Option, Schema } from "effect";
import { createClient } from "redis";

const client = createClient({ url: process.env.REDIS_URL });
await client.connect();

const command = <A>(operation: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => new RedisCommandError({ operation, message: operation, cause }),
  });

const evalReply = (reply: unknown): Effect.Effect<string, RedisCommandError> =>
  Schema.decodeUnknownEffect(Schema.String)(reply).pipe(
    Effect.mapError(
      (cause) =>
        new RedisCommandError({
          operation: "eval",
          message: "EVAL returned a non-string reply",
          cause,
        }),
    ),
  );

const redis: RedisLike = {
  get: (key) =>
    command(`GET ${key}`, () => client.get(key)).pipe(
      Effect.map((value) => Option.fromNullishOr(value)),
    ),
  set: (key, value, options = {}) =>
    command(`SET ${key}`, () =>
      client.set(key, value, {
        ...(options.nx === true ? { NX: true } : {}),
        ...(options.ttlMs === undefined ? {} : { PX: options.ttlMs }),
      }),
    ).pipe(Effect.map((reply) => reply === "OK")),
  del: (keys) => command("DEL", () => client.del([...keys])),
  eval: (script, keys, args) =>
    command("EVAL", () => client.eval(script, { keys: [...keys], arguments: [...args] })).pipe(
      Effect.flatMap(evalReply),
    ),
  scan: (cursor, options) =>
    command("SCAN", () => client.scan(cursor, { MATCH: options.match, COUNT: options.count })),
};

export const StoreLayer = layer(redis, { keyPrefix: "arona:" });
```

### ioredis

The same adapter shape works with `ioredis`: `get`, `set`, `del`, `eval` and
`scan` return promises, and `eval(script, keys.length, ...keys, ...args)` is
forwarded unchanged. Wrap each call with `Effect.tryPromise` and map the result
through the same `Option` / `Schema` helpers.

### Upstash

`@upstash/redis` exposes `get`, `set`, `del`, `eval` and `scan` over HTTP. The
store still uses one server-side `EVAL` per mutation, so Upstash's atomic script
execution gives the same compare-and-set behaviour. Keep `keyPrefix` short; it
is part of every key.

### One layer, no wiring

`layer(redis)` provides `MessageSessionStore` directly:

```ts
import { Effect } from "effect";
import { MessageSessionStore } from "@arona/core";
import { StoreLayer } from "./redis";

const program = Effect.gen(function* () {
  const store = yield* MessageSessionStore;
  const found = yield* store.get("session-id");
  return found;
}).pipe(Effect.provide(StoreLayer));
```

`make(redis, options)` returns the same store value without a `Layer`, which is
handy in tests and scripts.

## What the store offers

`consistency` is `"strong"`. Every mutation commits through one Lua script, so
the version check, the lease check, the record write and the message index
change are one Redis operation.

| Operation       | Script behaviour                                                                                                                                                                  |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create`        | `EXISTS` → `SET` + `PEXPIRE`, `ZADD` into the session index, and `SET` the message index key. Refuses duplicates.                                                                 |
| `update`        | Compare internal `rev`, reject closed/expired, compare the interaction version, require the lease owner when given, then `SET` + `PEXPIRE`/`PERSIST` and reindex the message key. |
| `setState`      | Same compare-and-set as `update`, without bumping the interaction version.                                                                                                        |
| `attachMessage` | Same compare-and-set on `rev`, without a version precondition; removes the old message key and writes the new one.                                                                |
| `close`         | Marks the record closed, bumps version and `rev`, and recomputes the TTL from `expiresAt`. Closing twice is a no-op, and an expired record can still be closed.                   |
| `acquire`       | Rejects missing/closed/expired sessions; replaces a free or expired lease, refuses a live foreign lease, and expires the lease key with its TTL.                                  |
| `renew`         | Extends only an unexpired lease still owned by the caller.                                                                                                                        |
| `release`       | Deletes the lease only when the caller still owns it.                                                                                                                             |
| `listActive`    | `ZRANGEBYLEX` over the session index, skips closed/expired records, and drops index members whose key is gone.                                                                    |
| `sweep`         | The same bounded page, deleting closed/expired sessions plus their message and lease keys and index member.                                                                       |

Keys use one namespace:

```text
<prefix>session:<id>    JSON envelope { rev, session }
<prefix>message:<id>    session id
<prefix>lease:<id>      JSON { owner, until }
<prefix>sessions        sorted set of session ids (score 0)
```

The envelope's `rev` is internal. Every write bumps it, including writes that
do not bump the public session version. That is what lets `attachMessage` and
`setState` detect a concurrent write and retry instead of silently losing it.

## Expiry and TTL

A session with `expiresAt` gets a Redis `PEXPIRE` at
`expiresAt + expiryGraceMs`. The grace (one minute by default) keeps an expired
record observable long enough for `get` to return it and for mutations to
report `SessionExpired`; without it Redis would evict the key first and the
session would look missing.

Sessions without `expiresAt` have no TTL. `sweep` is still the authority for
removing closed records. A message key and a lease key carry the same TTL as
their session, so a TTL eviction does not leave a permanent reverse-index entry.

## Consistency caveats

- **Use one primary for session writes.** Scripts are atomic on the primary, but
  a read from an asynchronous replica can be stale. Point the client at the
  primary (or use a primary-read policy) when a worker may resume a session.
- **Redis Cluster needs a hash-tagged prefix.** The scripts touch the session,
  index, message and lease keys together. Configure a prefix such as
  `{arona}:`, so every key for one deployment lands in the same slot. Dynamic
  message and lease keys are built from that same prefix.
- **Do not let the keyspace evict sessions.** Set `maxmemory-policy` to
  `noeviction`, or at least a `volatile-*` policy that cannot evict persistent
  session keys. Evicted sessions are lost, not merely expired.
- **Failover can lose an acknowledged write.** Redis replication is
  asynchronous unless you use `WAIT`/AOF `always` with the appropriate
  durability trade-off. The store is strongly consistent against the primary,
  not across a failover that drops the last write.
- **The clock is yours.** `expiresAt`, lease `until` and the TTL calculation use
  the injected `clock`, not the Redis server clock. Keep the workers' clocks
  synchronized (NTP) or pass a shared clock.
- **TTL is a cleanup hint, not the session protocol.** A record can disappear
  before `sweep` sees it. `listActive` and `sweep` tolerate missing keys and
  prune their index members.

## Public API

```ts
export interface RedisLike {
  get(key: string): Effect.Effect<Option.Option<string>, RedisCommandError>;
  set(key: string, value: string, options?: RedisSetOptions): Effect.Effect<boolean, RedisCommandError>;
  del(keys: ReadonlyArray<string>): Effect.Effect<number, RedisCommandError>;
  eval(script: string, keys: ReadonlyArray<string>, args: ReadonlyArray<string>): Effect.Effect<string, RedisCommandError>;
  scan(cursor: string, options: RedisScanOptions): Effect.Effect<RedisScanPage, RedisCommandError>;
}

export declare class RedisCommandError extends Schema.TaggedError<...> {}

export interface RedisStoreOptions {
  readonly keyPrefix?: string;
  readonly clock?: () => number;
  readonly expiryGraceMs?: number;
}

export const make: (client: RedisLike, options?: RedisStoreOptions) => StrongMessageSessionStore;
export const layer: (client: RedisLike, options?: RedisStoreOptions) => Layer.Layer<MessageSessionStore>;
export const DEFAULT_KEY_PREFIX: "arona:";
export const DEFAULT_EXPIRY_GRACE_MS: 60_000;
```

`RedisCommandError` is the only error a driver adapter reports. The store maps
every driver failure to Arona's `SessionStoreError`, so callers keep the session
error vocabulary they already handle.

## Tests

The package ships a local fake Redis (`src/testing/fake.ts`) that executes the
same script semantics in memory. It yields before each command so concurrent
writer tests really interleave, and it models key TTLs.

`src/testing/conformance.test.ts` runs the shared
[`@arona/store-conformance`](../store-conformance/README.md) kit against the fake:

```ts
describeStoreConformance("@arona/store-redis", {
  open: (clock) =>
    Effect.gen(function* () {
      const client = yield* makeFakeRedis({ clock });
      return { store: make(client, { clock }) };
    }),
  numRuns: 40,
});
```

Omitting `reset` makes the kit reopen the fake for each generated sequence, so
state cannot leak. The kit owns the lifecycle, paging, wall-clock and
differential-vs-`MemoryStore` checks. `src/testing/store.test.ts` adds the
Redis-specific cases: compare-and-set conflicts, lease mutual exclusion and
expiry, logical expiry, Redis TTL eviction, message attach/reindex, bounded
sweep, concurrent writers, key prefixes, and the `Layer`.

## Run it

```sh
vpr --filter @arona/store-redis check:types
vpr --filter @arona/store-redis check:lint
vpr --filter @arona/store-redis test
vpr --filter @arona/store-redis build
```

`test` needs `@arona/core` and `@arona/store-conformance` built first, as with
the other store packages:

```sh
vpr --filter @arona/core build
vpr --filter @arona/store-conformance build
vpr --filter @arona/store-redis test
```
