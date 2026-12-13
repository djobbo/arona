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
closes the pool when the layer scope ends. Pass it as the `store` of
`Discord.program`:

```ts
import { Intent, bot, program, runtime, transport } from "@arona/platform-discord";
import * as PostgresStore from "@arona/store-postgres";
import { Config, Effect, Redacted } from "effect";

const app = Effect.gen(function* () {
  const config = yield* Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    clientId: Config.String("DISCORD_APP_ID"),
    databaseUrl: Config.Redacted("DATABASE_URL"),
  });

  yield* program(bot({ name: "my-bot", commands: [], intents: [Intent.Guilds] }), {
    transport: transport.gateway({ token: config.token, intents: [Intent.Guilds] }),
    runtime: runtime.node,
    clientId: config.clientId,
    store: PostgresStore.layer({ url: Redacted.value(config.databaseUrl) }),
  });
});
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

The starter's `src/health.ts` shows the HTTP side using Effect's `HttpServer`:
`/healthz` always answers 200, `/readyz` answers 503 when `ping` fails.
`NodeRuntime.runMain` turns `SIGTERM` into an interrupt, and the layer's scope
finalizer closes the pool after in-flight work drains.

## Own the client

`open`, `migrate`, `make` and `layerFrom` are available when a process opens
one client for both the bot and other services:

```ts
import { MessageSessionStore } from "@arona/core";
import * as PostgresStore from "@arona/store-postgres";
import { Effect, Layer } from "effect";

const sessions =
  yield *
  Effect.scoped(
    Effect.gen(function* () {
      const sql = yield* PostgresStore.open({ url: process.env.DATABASE_URL! });
      yield* PostgresStore.migrate(sql);
      const store = PostgresStore.make(sql);
      return Layer.succeed(MessageSessionStore, store);
    }),
  );
```

## Adapter conformance

Every durable store must pass `@arona/store-conformance`: the lifecycle,
bounded pagination and sweeping, and a differential property test against the
in-memory reference store. Adapter authors add one test file:

```ts
import { Effect } from "effect";
import { describeStoreConformance } from "@arona/store-conformance";
import { flush, open } from "../redis.ts";

describeStoreConformance("@arona/store-redis", {
  open: (clock) => Effect.map(open({ url, clock }), (store) => ({ store, reset: flush })),
});
```

`open` receives the clock used by the property test and returns the store plus
the reset effect that removes sessions between runs. The PostgreSQL package
runs the same suite against a real server when `ARONA_TEST_POSTGRES_URL` is set;
CI starts a `postgres:17` service for it. See
[store conformance](../store-conformance/) for the full contract and adoption
steps.
