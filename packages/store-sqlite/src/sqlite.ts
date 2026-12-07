import {
  MessageSessionStore,
  migrateSqlSessionStore,
  nowMillis,
  sqlSessionStore,
  SessionStoreError,
  storeError,
  type StrongMessageSessionStore,
} from "@arona/core";
import { SqliteClient } from "@effect/sql-sqlite-node";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { Context, Duration, Effect, FileSystem, Layer, Path, type Scope } from "effect";
import { SqlClient } from "effect/sql";

const isMemory = (filename: string): boolean => filename === ":memory:" || filename.trim() === "";

const targetOf = (filename: string): string => (filename.trim() === "" ? ":memory:" : filename);

const nodeFileServices = Layer.merge(NodeFileSystem.layer, NodePath.layer);

const ensureDirectory = (filename: string): Effect.Effect<void, SessionStoreError> =>
  Effect.gen(function* () {
    if (isMemory(filename)) return;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(path.dirname(path.resolve(filename)), { recursive: true });
  }).pipe(
    Effect.mapError((cause) => storeError(`SQLite directory failed: ${filename}`, cause)),
    Effect.provide(nodeFileServices),
  );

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
export const open = (
  filename: string,
  options: { readonly busyTimeoutMs?: number | undefined } = {},
): Effect.Effect<SqlClient.SqlClient, SessionStoreError, Scope.Scope> =>
  Effect.gen(function* () {
    const target = targetOf(filename);
    yield* ensureDirectory(target);
    const context = yield* Layer.build(clientLayer(target, options.busyTimeoutMs)).pipe(
      Effect.mapError((cause) => storeError(`SQLite open failed: ${target}`, cause)),
    );
    return Context.get(context, SqlClient.SqlClient);
  });

/** Applies the store schema. Safe to run on every startup. */
export const migrate = migrateSqlSessionStore;

/** The SQLite-backed session store for an open Effect SQL client. */
export const make = (
  client: SqlClient.SqlClient,
  clock: () => number = nowMillis,
): StrongMessageSessionStore => sqlSessionStore(client, clock);

/** A Layer for an already-open SQLite client. */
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

/**
 * Opens, migrates and owns a libSQL database for the lifetime of a scope.
 *
 * The client is closed when the layer scope ends. Pass this layer to a platform
 * client and it picks the store up from the context, so resumable messages need
 * no separate `open`/`migrate`/`make` wiring. Migrations run by default; pass
 * `{ migrate: false }` to skip them.
 */
const layerOwned = (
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
      Layer.unwrap(Effect.fail(storeError(`SQLite open failed: ${target}`, cause))),
    ),
  );
  return Layer.unwrap(
    ensureDirectory(target).pipe(
      Effect.as(
        Layer.effect(
          MessageSessionStore,
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            if (options.migrate !== false) yield* migrate(sql);
            return make(sql, options.clock ?? nowMillis);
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
}): Layer.Layer<MessageSessionStore, SessionStoreError> => layerOwned(options.filename, options);
