import { mkdirSync } from "node:fs";
import path from "node:path";
import {
  MessageSessionStore,
  migrateSqlSessionStore,
  nowMillis,
  sqlSessionStore,
  SessionStoreError,
  type MessageSessionStoreShape,
} from "@arona/core";
import { SqliteClient } from "@effect/sql-sqlite-node";
import { Context, Duration, Effect, Layer, type Scope } from "effect";
import { SqlClient } from "effect/sql";

const isMemory = (filename: string): boolean => filename === ":memory:" || filename.trim() === "";

const targetOf = (filename: string): string => (filename.trim() === "" ? ":memory:" : filename);

const fail = (message: string, cause: unknown): SessionStoreError =>
  new SessionStoreError({ message, cause });

const ensureDirectory = (filename: string): Effect.Effect<void, SessionStoreError> =>
  Effect.try({
    try: () => {
      if (!isMemory(filename)) {
        mkdirSync(path.dirname(path.resolve(filename)), { recursive: true });
      }
    },
    catch: (cause) => fail(`SQLite directory failed: ${filename}`, cause),
  });

const clientLayer = (filename: string, busyTimeoutMs: number | undefined) => {
  const target = targetOf(filename);
  const requested = busyTimeoutMs ?? 5_000;
  const timeout = Number.isFinite(requested) && requested > 0 ? Math.trunc(requested) : 5_000;
  return SqliteClient.layer({
    filename: target,
    busyTimeout: Duration.millis(timeout),
    ...(isMemory(target) ? { disableWAL: true } : {}),
  });
};

/**
 * Opens a node SQLite client.
 *
 * File paths get their parent directories created. `:memory:` stays in
 * process. File databases use WAL so another process can read the file while
 * the bot is running. Close the surrounding Scope to release the client.
 */
export const openSqlite = (
  filename: string,
  options: { readonly busyTimeoutMs?: number | undefined } = {},
): Effect.Effect<SqlClient.SqlClient, SessionStoreError, Scope.Scope> =>
  Effect.gen(function* () {
    const target = targetOf(filename);
    yield* ensureDirectory(target);
    const context = yield* Layer.build(clientLayer(target, options.busyTimeoutMs)).pipe(
      Effect.mapError((cause) => fail(`SQLite open failed: ${target}`, cause)),
    );
    return Context.get(context, SqlClient.SqlClient);
  });

/** Applies the store schema. Safe to run on every startup. */
export const migrateSqlite = migrateSqlSessionStore;

/** Namespace aliases for the low-level SQLite operations. */
export const open = openSqlite;
export const migrate = migrateSqlite;

/** The SQLite-backed session store for an open Effect SQL client. */
export const sqliteSessionStore = (
  client: SqlClient.SqlClient,
  clock: () => number = nowMillis,
): MessageSessionStoreShape => sqlSessionStore(client, clock);

/** A Layer for an already-open SQLite client. */
export const layerSqlite = (
  client: SqlClient.SqlClient,
  options: { readonly migrate?: boolean; readonly clock?: (() => number) | undefined } = {},
): Layer.Layer<MessageSessionStore, SessionStoreError> =>
  Layer.effect(
    MessageSessionStore,
    (options.migrate === true ? migrateSqlite(client) : Effect.void).pipe(
      Effect.as(sqliteSessionStore(client, options.clock ?? nowMillis)),
    ),
  );

/**
 * Opens, migrates and owns a libSQL database for the lifetime of a scope.
 *
 * The client is closed when the layer scope ends. Pass this layer to a platform
 * client and it picks the store up from the context, so resumable messages need
 * no separate `openSqlite`/`migrateSqlite`/`sqliteSessionStore` wiring.
 * Migrations run by default; pass `{ migrate: false }` to skip them.
 */
export const layerSqliteFile = (
  filename: string,
  options: {
    readonly migrate?: boolean;
    readonly clock?: (() => number) | undefined;
    readonly busyTimeoutMs?: number | undefined;
  } = {},
): Layer.Layer<MessageSessionStore, SessionStoreError> => {
  const target = targetOf(filename);
  const client = clientLayer(target, options.busyTimeoutMs).pipe(
    Layer.catchCause((cause): Layer.Layer<SqlClient.SqlClient, SessionStoreError> =>
      Layer.unwrap(Effect.fail(fail(`SQLite open failed: ${target}`, cause))),
    ),
  );
  return Layer.unwrap(
    ensureDirectory(target).pipe(
      Effect.as(
        Layer.effect(
          MessageSessionStore,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            if (options.migrate !== false) yield* migrateSqlite(sql);
            return sqliteSessionStore(sql, options.clock ?? nowMillis);
          }),
        ).pipe(Layer.provide(client)),
      ),
    ),
  );
};

/** The canonical resource-owning SQLite layer. */
export const layer = (options: {
  readonly filename: string;
  readonly migrate?: boolean;
  readonly clock?: (() => number) | undefined;
  readonly busyTimeoutMs?: number | undefined;
}): Layer.Layer<MessageSessionStore, SessionStoreError> =>
  layerSqliteFile(options.filename, options);

/** A layer for a client whose lifetime the caller owns. */
export const layerFrom = layerSqlite;

/** Raw store construction for tests and advanced wiring. */
export const make = sqliteSessionStore;
