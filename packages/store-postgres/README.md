# `@arona/store-postgres`

A durable `MessageSessionStore` for Arona on PostgreSQL, built on Effect SQL and
`@effect/sql-pg`.

## Why

A Discord or Slack button that survives a deploy needs the session record to be
durable and safe under concurrent writers. This package gives you:

- the compare-and-swap, cursor pagination and lease rules from
  `@arona/core`'s shared SQL store, with PostgreSQL placeholder and
  `ON CONFLICT` syntax;
- a scoped pool that closes on shutdown, so `SIGTERM` drains without leaked
  connections;
- idempotent schema statements and SQL migrations for external tools;
- a one-round-trip readiness probe for load balancers.

Every write goes through the same `advanceSession` transition as the in-memory,
SQLite and D1 stores, so a record resumed from PostgreSQL behaves exactly like a
record resumed from any other adapter.

## Install

```sh
pnpm add @arona/store-postgres @effect/sql-pg effect
```

## Provide the store

`layer` opens a pool, migrates, provides `MessageSessionStore`, and closes the
pool when its scope ends:

```ts
import { Intent, bot, program, runtime, transport } from "@arona/platform-discord";
import * as PostgresStore from "@arona/store-postgres";
import { NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Layer, Redacted } from "effect";

const config = Effect.gen(function* () {
  return yield* Config.all({
    token: Config.Redacted("DISCORD_APP_TOKEN"),
    clientId: Config.String("DISCORD_APP_ID"),
    databaseUrl: Config.Redacted("DATABASE_URL"),
  });
});

const app = Effect.gen(function* () {
  const cfg = yield* config;
  const botProgram = program(bot({ name: "my-bot", commands: [], intents: [Intent.Guilds] }), {
    transport: transport.gateway({ token: cfg.token, intents: [Intent.Guilds] }),
    runtime: runtime.node,
    clientId: cfg.clientId,
    store: PostgresStore.layer({ url: Redacted.value(cfg.databaseUrl) }),
  });
  yield* botProgram;
});

NodeRuntime.runMain(app);
```

Migrations run by default. Pass `{ migrate: false }` when Flyway, Atlas, Drizzle
or your platform owns the schema. The SQL files in
`packages/store-postgres/migrations` are idempotent and can be applied by any
tool.

## Own the client

When one process owns a client for the bot and other services, use `open` and
`make`. The client is scoped and closes with the scope:

```ts
import { MessageSessionStore } from "@arona/core";
import * as PostgresStore from "@arona/store-postgres";
import { Effect, Layer } from "effect";

const program = Effect.scoped(
  Effect.gen(function* () {
    const client = yield* PostgresStore.open({ url: process.env.DATABASE_URL! });
    yield* PostgresStore.migrate(client);
    const store = PostgresStore.make(client);

    // Provide the store to anything that needs it.
    const sessions = Layer.succeed(MessageSessionStore, store);
    yield* Effect.never.pipe(Effect.provide(sessions));
  }),
);
```

`make(client, clock?)` accepts an injected clock (epoch milliseconds) for
deterministic tests. `layerFrom(client, { migrate, clock })` wraps an
already-open client in the store layer.

## Health checks

`ping(client)` is one `SELECT 1` with a five second default timeout. Wire it to
a **readiness** endpoint, not a liveness endpoint, so an instance with a broken
pool is removed from rotation without being restarted in a loop:

```ts
const alive = yield * PostgresStore.ping(client);
```

The production starter shows the HTTP side: `/healthz` always answers 200,
`/readyz` answers 503 when `ping` fails.

## Migrations

`migrate(client)` runs the same idempotent statements as the shipped files:

- `0001_message_sessions.sql` - the session table and its two indexes.
- `0002_session_leases.sql` - the lease columns used by the interaction
  coordinator.

`migrationsDir` (from `@arona/store-postgres/migrations`) is the absolute path
for tools that apply files.

## Conformance

The package runs `@arona/store-conformance` against a real PostgreSQL server
when `ARONA_TEST_POSTGRES_URL` is set:

```sh
docker compose -f examples/production/docker-compose.yml up -d postgres
ARONA_TEST_POSTGRES_URL=postgres://arona:arona@localhost:5432/arona \
  vpr --filter @arona/store-postgres test
```

Without the variable the suite is skipped, so the default test run is hermetic.

## API

```ts
export { layer, layerFrom, make, migrate, open, ping } from "./postgres";
export type { PostgresOptions } from "./postgres";
```

- `layer(options)` - `Layer<MessageSessionStore, SessionStoreError>` that owns
  the pool and migrates by default.
- `layerFrom(client, options)` - `Layer<MessageSessionStore>` for an existing
  client.
- `open(options)` - `Effect<SqlClient, SessionStoreError, Scope>` that opens the
  pool.
- `make(client, clock?)` - the store value for an open client.
- `migrate(client)` - applies the schema; safe on every startup.
- `ping(client, { timeout? })` - readiness probe.
- `PostgresOptions` - `{ url }` or `{ config: PgClient.PgClientConfig }`.
