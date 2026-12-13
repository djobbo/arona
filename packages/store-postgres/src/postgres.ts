import {
  MessageSessionStore,
  nowMillis,
  sqlSessionStore,
  SessionStoreError,
  storeError,
  type StrongMessageSessionStore,
} from "@arona/core";
import { PgClient } from "@effect/sql-pg";
import { Context, Duration, Effect, Layer, Redacted, type Scope } from "effect";
import { SqlClient } from "effect/sql";

const TABLE = "arona_message_sessions";

const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS ${TABLE} (
  id TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  rev INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  component TEXT NOT NULL,
  build TEXT NOT NULL,
  props TEXT NOT NULL,
  state TEXT,
  timers TEXT,
  message_id TEXT,
  channel_id TEXT,
  guild_id TEXT,
  ephemeral INTEGER NOT NULL,
  created_at DOUBLE PRECISION NOT NULL,
  updated_at DOUBLE PRECISION NOT NULL,
  expires_at DOUBLE PRECISION,
  last_interaction_id TEXT
)`;

const CREATE_INDEXES = [
  `CREATE INDEX IF NOT EXISTS ${TABLE}_message ON ${TABLE} (message_id)`,
  `CREATE INDEX IF NOT EXISTS ${TABLE}_active ON ${TABLE} (status, expires_at)`,
];

// PostgreSQL has no `PRAGMA table_info`; `ADD COLUMN IF NOT EXISTS` keeps the
// schema path idempotent for databases created before leases existed.
const ADD_LEASE_OWNER = `ALTER TABLE ${TABLE} ADD COLUMN IF NOT EXISTS lease_owner TEXT`;
const ADD_LEASE_UNTIL = `ALTER TABLE ${TABLE} ADD COLUMN IF NOT EXISTS lease_until DOUBLE PRECISION`;
// SQLite migrations cannot use `IF NOT EXISTS` on ADD COLUMN, so this store
// keeps the idempotent ALTER for databases created before timers existed.
const ADD_TIMERS = `ALTER TABLE ${TABLE} ADD COLUMN IF NOT EXISTS timers TEXT`;
const ADD_REV = `ALTER TABLE ${TABLE} ADD COLUMN IF NOT EXISTS rev INTEGER NOT NULL DEFAULT 0`;

/** Connection settings for the PostgreSQL store. */
export type PostgresOptions =
  | { readonly url: string; readonly config?: undefined }
  | { readonly config: PgClient.PgClientConfig; readonly url?: undefined };

const configOf = (options: PostgresOptions): PgClient.PgClientConfig =>
  options.url !== undefined ? { url: Redacted.make(options.url) } : options.config;

// Keep the log-safe target: host and database are useful, credentials are not.
const target = (options: PostgresOptions): string => {
  if (options.url !== undefined) return "configured url";
  const host = options.config.host ?? "configured client";
  return options.config.database === undefined ? host : `${host}/${options.config.database}`;
};

const clientLayer = (options: PostgresOptions) =>
  PgClient.layer(configOf(options)).pipe(
    Layer.catchCause(
      (cause): Layer.Layer<PgClient.PgClient | SqlClient.SqlClient, SessionStoreError> =>
        Layer.unwrap(Effect.fail(storeError(`Postgres open failed: ${target(options)}`, cause))),
    ),
  );

/**
 * Applies the store schema. Safe to run on every startup.
 *
 * Every statement is idempotent: `CREATE ... IF NOT EXISTS` and
 * `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`. Use the files in `migrations/`
 * when an external migration tool owns the schema instead.
 */
export const migrate: (client: SqlClient.SqlClient) => Effect.Effect<void, SessionStoreError> = (
  client,
) =>
  Effect.gen(function* () {
    const execute = (statement: string) =>
      Effect.mapError(client.unsafe(statement), (cause) =>
        storeError("Postgres session migration failed", cause),
      );
    yield* execute(CREATE_TABLE);
    for (const statement of CREATE_INDEXES) yield* execute(statement);
    yield* execute(ADD_LEASE_OWNER);
    yield* execute(ADD_LEASE_UNTIL);
    yield* execute(ADD_TIMERS);
    yield* execute(ADD_REV);
  });

/** A single round-trip liveness probe for a health endpoint. */
export const ping = (
  client: SqlClient.SqlClient,
  options: { readonly timeout?: Duration.Input | undefined } = {},
): Effect.Effect<void, SessionStoreError> =>
  Effect.mapError(client`SELECT 1`, (cause) =>
    storeError("Postgres health check failed", cause),
  ).pipe(
    Effect.asVoid,
    Effect.timeoutOrElse({
      duration: options.timeout ?? Duration.seconds(5),
      orElse: () => Effect.fail(storeError("Postgres health check timed out", undefined)),
    }),
  );

/** The PostgreSQL-backed session store for an open Effect SQL client. */
export const make = (
  client: SqlClient.SqlClient,
  clock: () => number = nowMillis,
): StrongMessageSessionStore =>
  sqlSessionStore(client, clock, { insertIgnore: "on-conflict-do-nothing" });

/** A Layer for an already-open PostgreSQL client. */
export const layerFrom = (
  client: SqlClient.SqlClient,
  options: { readonly migrate?: boolean; readonly clock?: (() => number) | undefined } = {},
): Layer.Layer<MessageSessionStore, SessionStoreError> =>
  Layer.effect(
    MessageSessionStore,
    (options.migrate === true ? migrate(client) : Effect.void).pipe(
      Effect.as(make(client, options.clock ?? nowMillis)),
    ),
  );

/** Opens a scoped PostgreSQL client. */
export const open = (
  options: PostgresOptions,
): Effect.Effect<SqlClient.SqlClient, SessionStoreError, Scope.Scope> =>
  Layer.build(clientLayer(options)).pipe(
    Effect.map((context) => Context.get(context, SqlClient.SqlClient)),
  );

/**
 * Opens, migrates and owns a PostgreSQL connection pool for the layer scope.
 *
 * Migrations run by default; pass `{ migrate: false }` when a deployment tool
 * owns the schema. The pool closes when the layer scope ends, so process
 * shutdown releases connections without extra wiring.
 */
export const layer = (
  options: PostgresOptions & {
    readonly migrate?: boolean;
    readonly clock?: (() => number) | undefined;
  },
): Layer.Layer<MessageSessionStore, SessionStoreError> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      if (options.migrate !== false) yield* migrate(sql);
      return make(sql, options.clock ?? nowMillis);
    }).pipe(Effect.map((store) => Layer.effect(MessageSessionStore, Effect.succeed(store)))),
  ).pipe(Layer.provide(clientLayer(options)));
