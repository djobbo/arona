---
title: PostgreSQL
description: A production session store with migrations, pooling, health checks and Docker Compose.
sidebar:
  order: 5
---

`@arona/store-postgres` is a `MessageSessionStore` on Effect SQL and
`@effect/sql-pg`. It shares the compare-and-swap, pagination and lease rules
with the SQLite and D1 stores, so a gateway fleet can restart and resume
messages while several replicas race on the same interaction.

The package is the durable half of the
[production starter](https://github.com/djobbo/arona/tree/main/examples/production):
`docker compose up --build` brings up PostgreSQL, the bot, a health check and
Jaeger for OTLP traces.

## Provide a store

`Postgres.layer` opens a pool, applies the schema, provides the store, and
closes the pool when the layer scope ends:

```ts
import { DiscordGatewayClient } from "@arona/platform-discord";
import * as PostgresStore from "@arona/store-postgres";
import { Layer } from "effect";

const sessions = PostgresStore.layer({
  url: process.env.DATABASE_URL!,
});

const clientLayer = DiscordGatewayClient.layer({
  token,
  clientId,
  intents,
  devGuildId,
  build,
}).pipe(Layer.provide(sessions));
```

Migrations run by default. Pass `{ migrate: false }` when Flyway, Atlas,
Drizzle or your platform owns the schema; the SQL files in
`packages/store-postgres/migrations` are idempotent and can be applied by any
tool.

## Health checks and shutdown

`Postgres.ping(client)` is one `SELECT 1` with a five second timeout. Wire it to
a readiness endpoint, not a liveness endpoint, so an instance with a broken
pool is removed from rotation without being restarted in a loop:

```ts
yield * PostgresStore.ping(client);
```

The starter's `src/health.ts` shows the HTTP side: `/healthz` always answers
200, `/readyz` answers 503 when `ping` fails. `NodeRuntime.runMain` turns
`SIGTERM` into an interrupt, and the layer's scope finalizer closes the pool
after in-flight work drains.

## Own the client

`open`, `migrate`, `make` and `layerFrom` are available when a process opens
one client for both the bot and other services:

```ts
import * as PostgresStore from "@arona/store-postgres";
import { Effect } from "effect";

const sessions =
  yield *
  Effect.scoped(
    Effect.gen(function* () {
      const sql = yield* PostgresStore.open({ url: process.env.DATABASE_URL! });
      yield* PostgresStore.migrate(sql);
      return PostgresStore.make(sql);
    }),
  );
```

## Adapter conformance

Every durable store must pass `@arona/store-conformance`: the lifecycle,
bounded pagination and sweeping, and a differential property test against the
in-memory reference store. Adapter authors add one test file:

```ts
import { describeStoreConformance } from "@arona/store-conformance";

describeStoreConformance("@arona/store-redis", {
  open: (clock) => RedisStore.open({ url, clock }),
  reset: () => RedisStore.flush(),
});
```

`open` receives the clock used by the property test, and `reset` removes
sessions between runs. The PostgreSQL package runs the same suite against a
real server when `ARONA_TEST_POSTGRES_URL` is set; CI starts a `postgres:17`
service for it.
