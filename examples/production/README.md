# Production starter

One command from clone to a running, resumable bot:

```sh
cp examples/production/.env.example examples/production/.env
# fill in DISCORD_APP_TOKEN and DISCORD_APP_ID
docker compose -f examples/production/docker-compose.yml --env-file examples/production/.env up --build
```

That starts:

- `postgres` - PostgreSQL 17 with a health check and a named volume.
- `bot` - the Arona gateway with the `@arona/store-postgres` session store.
  Every component interaction writes through PostgreSQL compare-and-set, so a
  restart resumes open messages instead of orphaning their buttons.
- `jaeger` - an OTLP endpoint and UI at <http://localhost:16686>.

## What the starter adds over `examples/default`

- **Durable sessions.** `Postgres.layer` opens a pool, applies the schema on
  boot, and closes the pool when the process receives `SIGTERM`. Pass
  `{ migrate: false }` when a deployment tool owns migrations.
- **Health checks.** `GET /healthz` is liveness; `GET /readyz` runs
  `SELECT 1` against PostgreSQL with a five second timeout and answers `503`
  when the store is unreachable.
- **Graceful shutdown.** `NodeRuntime.runMain` interrupts the program on
  `SIGINT`/`SIGTERM`; finalizers drain the gateway, flush OTel, close the health
  server and release the pool. Compose's `stop_grace_period` defaults are
  enough because the shutdown is bounded.
- **OpenTelemetry.** `Telemetry.layerFromEnv` reads the standard `OTEL_*`
  variables. Set `OTEL_EXPORTER_OTLP_ENDPOINT` to send traces, metrics and
  Effect logs; unset it to run without exporters. `ARONA_TELEMETRY_CONSOLE=true`
  prints spans to stdout instead.
- **CI.** The repository's Code QA workflow runs `vpr check`, `vpr test` and
  `vpr build`; a PostgreSQL service job runs the store conformance suite
  against a real server.

## Local development without Docker

```sh
docker compose -f examples/production/docker-compose.yml --env-file examples/production/.env up -d postgres jaeger
cp examples/production/.env.example examples/production/.env
vp install
vpr --filter @arona-ex/production dev
```

## Migrations

The package ships idempotent SQL in `packages/store-postgres/migrations` for
tools such as Atlas, Flyway or Drizzle:

- `0001_message_sessions.sql` - the session table and its two indexes.
- `0002_session_leases.sql` - the lease columns used by the interaction
  coordinator.

`migrate()` in the package applies the same statements, so a small deployment
can let the process own the schema. Use one or the other; both are safe to
re-run.

## Scaling

The store is a strong compare-and-set implementation. Run as many bot
replicas as Discord sharding requires: each one opens its own pool, and the
version check in `update` decides which interaction wins. `sweep` and
`listActive` are cursor-paged, so a resume after downtime never materializes
the whole table.

## Contributing an adapter

`@arona/store-conformance` is the contract every durable store must pass:

```ts
import { Effect } from "effect";
import { describeStoreConformance } from "@arona/store-conformance";

describeStoreConformance("@arona/store-redis", {
  open: (clock) =>
    Effect.map(RedisStore.open({ url, clock }), (store) => ({
      store,
      reset: RedisStore.flush,
    })),
});
```

The suite covers the lifecycle, bounded pagination and sweeping, and a
differential property test against the in-memory reference store. Run it with
`ARONA_TEST_POSTGRES_URL` set for the PostgreSQL example:

```sh
ARONA_TEST_POSTGRES_URL=postgres://arona:arona@localhost:5432/arona \
  vpr --filter @arona/store-postgres test
```
