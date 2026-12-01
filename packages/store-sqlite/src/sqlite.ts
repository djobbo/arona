import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  advanceError,
  advanceSession,
  checkSessionMutable,
  MessageSessionSchema,
  MessageSessionStore,
  type MessageSession,
  type MessageSessionStoreShape,
  type SessionStatus,
  SessionAdvance,
  SessionAlreadyExists,
  SessionConflict,
  SessionMutation,
  SessionLeaseLost,
  SessionNotFound,
  SessionStoreError,
  sessionPageLimit,
} from "@arona/core";
import { DateTime, Effect, Layer, Option, Schema } from "effect";

const TABLE = "arona_message_sessions";
const COLUMNS =
  "id, version, status, component, build, props, state, message_id, channel_id, guild_id, ephemeral, created_at, updated_at, expires_at, last_interaction_id";

const DDL = [
  `CREATE TABLE IF NOT EXISTS ${TABLE} (
    id TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    status TEXT NOT NULL,
    component TEXT NOT NULL,
    build TEXT NOT NULL,
    props TEXT NOT NULL,
    state TEXT,
    message_id TEXT,
    channel_id TEXT,
    guild_id TEXT,
    ephemeral INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    expires_at INTEGER,
    last_interaction_id TEXT,
    lease_owner TEXT,
    lease_until INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS ${TABLE}_message ON ${TABLE} (message_id)`,
  `CREATE INDEX IF NOT EXISTS ${TABLE}_active ON ${TABLE} (status, expires_at)`,
];

interface Row {
  readonly id: string;
  readonly version: number;
  readonly status: SessionStatus;
  readonly component: string;
  readonly build: string;
  readonly props: string;
  readonly state: string | null;
  readonly message_id: string | null;
  readonly channel_id: string | null;
  readonly guild_id: string | null;
  readonly ephemeral: number;
  readonly created_at: number;
  readonly updated_at: number;
  readonly expires_at: number | null;
  readonly last_interaction_id: string | null;
}

type SqlValue = null | number | bigint | string | Uint8Array;

const fail = (message: string, cause: unknown): SessionStoreError =>
  new SessionStoreError({ message, cause });

const sqlValue = (value: unknown): SqlValue => {
  if (value === undefined || value === null) return null;
  if (
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "string" ||
    value instanceof Uint8Array
  ) {
    return value;
  }
  if (typeof value === "boolean") return value ? 1 : 0;
  throw new TypeError(`Unsupported SQLite value: ${typeof value}`);
};

const sqlValues = (values: ReadonlyArray<unknown>): Array<SqlValue> => values.map(sqlValue);

const isMemory = (filename: string): boolean => filename === ":memory:" || filename.trim() === "";

const rowToSession = (row: Row): Effect.Effect<MessageSession, SessionStoreError> =>
  Effect.gen(function* () {
    const message =
      row.message_id === null
        ? undefined
        : {
            id: row.message_id,
            ...(row.channel_id === null ? {} : { channelId: row.channel_id }),
            ...(row.guild_id === null ? {} : { guildId: row.guild_id }),
          };
    const props = yield* Effect.try({
      try: () => JSON.parse(row.props),
      catch: (cause) => fail(`SQLite props failed to parse: ${row.id}`, cause),
    });
    const state =
      row.state === null || row.state === ""
        ? undefined
        : yield* Effect.try({
            try: () => JSON.parse(row.state as string),
            catch: (cause) => fail(`SQLite state failed to parse: ${row.id}`, cause),
          });
    return yield* Schema.decodeEffect(MessageSessionSchema)({
      id: row.id,
      version: row.version,
      status: row.status,
      component: row.component,
      build: row.build,
      props,
      state,
      ...(message === undefined ? {} : { message }),
      ephemeral: row.ephemeral === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ...(row.expires_at === null ? {} : { expiresAt: row.expires_at }),
      ...(row.last_interaction_id === null ? {} : { lastInteractionId: row.last_interaction_id }),
    }).pipe(
      Effect.mapError((cause) => fail(`SQLite session row failed to decode: ${row.id}`, cause)),
    );
  });

const nowMillis = (): number => DateTime.toEpochMillis(DateTime.nowUnsafe());

const encodedState = (session: MessageSession): string | null =>
  session.state === undefined ? null : JSON.stringify(session.state);

const messageField = (session: MessageSession, key: "id" | "channelId" | "guildId"): unknown =>
  session.message?.[key] ?? null;

const optional = (value: unknown): unknown => value ?? null;

const sharedValues = (session: MessageSession): ReadonlyArray<unknown> => [
  session.version,
  session.status,
  session.component,
  session.build,
  JSON.stringify(session.props ?? null),
  encodedState(session),
  messageField(session, "id"),
  messageField(session, "channelId"),
  messageField(session, "guildId"),
  session.ephemeral ? 1 : 0,
];

const mutableValues = (session: MessageSession): ReadonlyArray<unknown> => [
  ...sharedValues(session),
  session.updatedAt,
  optional(session.expiresAt),
  optional(session.lastInteractionId),
];

const valuesOf = (session: MessageSession): ReadonlyArray<unknown> => [
  session.id,
  ...sharedValues(session),
  session.createdAt,
  session.updatedAt,
  optional(session.expiresAt),
  optional(session.lastInteractionId),
];

const exec = (db: DatabaseSync, query: string): Effect.Effect<void, SessionStoreError> =>
  Effect.try({
    try: () => {
      db.exec(query);
    },
    catch: (cause) => fail(`SQLite exec failed: ${query}`, cause),
  });

const run = (
  db: DatabaseSync,
  query: string,
  values: ReadonlyArray<unknown>,
): Effect.Effect<number, SessionStoreError> =>
  Effect.try({
    try: () => Number(db.prepare(query).run(...sqlValues(values)).changes),
    catch: (cause) => fail(`SQLite run failed: ${query}`, cause),
  });

const first = <T>(
  db: DatabaseSync,
  query: string,
  values: ReadonlyArray<unknown> = [],
): Effect.Effect<T | undefined, SessionStoreError> =>
  Effect.try({
    try: () => {
      const row = db.prepare(query).get(...sqlValues(values));
      return row === undefined || row === null ? undefined : (row as T);
    },
    catch: (cause) => fail(`SQLite get failed: ${query}`, cause),
  });

const all = <T>(
  db: DatabaseSync,
  query: string,
  values: ReadonlyArray<unknown> = [],
): Effect.Effect<ReadonlyArray<T>, SessionStoreError> =>
  Effect.try({
    try: () => db.prepare(query).all(...sqlValues(values)) as unknown as ReadonlyArray<T>,
    catch: (cause) => fail(`SQLite all failed: ${query}`, cause),
  });

const getRow = (
  db: DatabaseSync,
  id: string,
): Effect.Effect<Option.Option<MessageSession>, SessionStoreError> =>
  first<Row>(db, `SELECT ${COLUMNS} FROM ${TABLE} WHERE id = ?`, [id]).pipe(
    Effect.flatMap((row) =>
      row === undefined
        ? Effect.succeed(Option.none<MessageSession>())
        : rowToSession(row).pipe(Effect.asSome),
    ),
  );

const conflictOrMissing = (
  db: DatabaseSync,
  id: string,
  expected: number,
): Effect.Effect<never, SessionStoreError | SessionNotFound | SessionConflict> =>
  Effect.gen(function* () {
    const found = yield* getRow(db, id);
    if (Option.isNone(found)) return yield* new SessionNotFound({ id });
    return yield* new SessionConflict({
      id,
      expected,
      actual: found.value.version,
    });
  });

/**
 * Opens a `node:sqlite` database.
 *
 * File paths get their parent directories created. `:memory:` stays in process.
 * File databases use WAL so another process can read the file while the bot is running.
 */
export const openSqlite = (
  filename: string,
  options: { readonly busyTimeoutMs?: number | undefined } = {},
): DatabaseSync => {
  const target = filename.trim() === "" ? ":memory:" : filename;
  const memory = isMemory(target);
  if (!memory) mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
  const db = new DatabaseSync(target);
  try {
    const requested = options.busyTimeoutMs ?? 5_000;
    const busyTimeoutMs =
      Number.isFinite(requested) && requested > 0 ? Math.trunc(requested) : 5_000;
    db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
    if (!memory) db.exec("PRAGMA journal_mode = WAL");
    return db;
  } catch (cause) {
    db.close();
    throw cause;
  }
};

/** Applies the store schema. Safe to run on every startup. */
export const migrateSqlite = (db: DatabaseSync): Effect.Effect<void, SessionStoreError> =>
  Effect.gen(function* () {
    yield* Effect.forEach(DDL, (statement) => exec(db, statement), { discard: true });
    const columns = yield* Effect.try({
      try: () =>
        db.prepare(`PRAGMA table_info(${TABLE})`).all() as unknown as ReadonlyArray<{
          readonly name: string;
        }>,
      catch: (cause) => fail(`SQLite table info failed: ${TABLE}`, cause),
    });
    const names = new Set(columns.map((column) => column.name));
    if (!names.has("lease_owner")) {
      yield* exec(db, `ALTER TABLE ${TABLE} ADD COLUMN lease_owner TEXT`);
    }
    if (!names.has("lease_until")) {
      yield* exec(db, `ALTER TABLE ${TABLE} ADD COLUMN lease_until INTEGER`);
    }
  });

/** Namespace aliases for the raw SQLite operations. */
export const open = openSqlite;
export const migrate = migrateSqlite;

/** The SQLite-backed session store for an open database. */
export const sqliteSessionStore = (
  db: DatabaseSync,
  clock: () => number = nowMillis,
): MessageSessionStoreShape => ({
  create: (session) =>
    run(
      db,
      `INSERT OR IGNORE INTO ${TABLE} (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      valuesOf(session),
    ).pipe(
      Effect.flatMap((changes) =>
        changes === 0 ? Effect.fail(new SessionAlreadyExists({ id: session.id })) : Effect.void,
      ),
    ),

  get: (id) => getRow(db, id),

  update: (id, expectedVersion, update, leaseOwner) =>
    Effect.gen(function* () {
      const now = clock();
      const found = yield* getRow(db, id);
      if (Option.isNone(found)) return yield* new SessionNotFound({ id });
      const current = found.value;
      const blocked = checkSessionMutable(current, now);
      if (blocked !== undefined) return yield* blocked;
      if (current.version !== expectedVersion) {
        return yield* new SessionConflict({
          id,
          expected: expectedVersion,
          actual: current.version,
        });
      }
      const advanced = advanceSession(current, SessionMutation.update({ now, update }));
      if (!SessionAdvance.$is("ok")(advanced)) return yield* advanceError(id, advanced);
      const next = advanced.session;
      const leaseSql = leaseOwner === undefined ? "" : " AND lease_owner = ? AND lease_until > ?";
      const leaseParams = leaseOwner === undefined ? [] : [leaseOwner, now];
      const changes = yield* run(
        db,
        `UPDATE ${TABLE}
         SET version = ?, status = ?, component = ?, build = ?, props = ?, state = ?,
             message_id = ?, channel_id = ?, guild_id = ?, ephemeral = ?, updated_at = ?,
             expires_at = ?, last_interaction_id = ?
         WHERE id = ? AND version = ?${leaseSql}`,
        [...mutableValues(next), id, expectedVersion, ...leaseParams],
      );
      if (changes === 0) {
        if (leaseOwner !== undefined) {
          const after = yield* getRow(db, id);
          if (Option.isSome(after) && after.value.version === expectedVersion) {
            return yield* new SessionLeaseLost({ id, owner: leaseOwner });
          }
        }
        return yield* conflictOrMissing(db, id, expectedVersion);
      }
      return next;
    }),

  setState: (id, expectedVersion, state) =>
    Effect.gen(function* () {
      const found = yield* getRow(db, id);
      if (Option.isNone(found)) return yield* new SessionNotFound({ id });
      const advanced = advanceSession(
        found.value,
        SessionMutation.setState({ now: clock(), state }),
      );
      if (!SessionAdvance.$is("ok")(advanced)) return yield* advanceError(id, advanced);
      const changes = yield* run(
        db,
        `UPDATE ${TABLE}
         SET state = ?, status = ?, updated_at = ?
         WHERE id = ? AND version = ?`,
        [
          advanced.session.state === undefined ? null : JSON.stringify(advanced.session.state),
          advanced.session.status,
          advanced.session.updatedAt,
          id,
          expectedVersion,
        ],
      );
      if (changes === 0) return yield* conflictOrMissing(db, id, expectedVersion);
      const after = yield* getRow(db, id);
      return Option.isNone(after) ? yield* new SessionNotFound({ id }) : after.value;
    }),

  attachMessage: (id, message) =>
    Effect.gen(function* () {
      const found = yield* getRow(db, id);
      if (Option.isNone(found)) return yield* new SessionNotFound({ id });
      const advanced = advanceSession(
        found.value,
        SessionMutation.attachMessage({ now: clock(), message }),
      );
      if (!SessionAdvance.$is("ok")(advanced)) return yield* advanceError(id, advanced);
      const changes = yield* run(
        db,
        `UPDATE ${TABLE}
         SET message_id = ?, channel_id = ?, guild_id = ?, updated_at = ?
         WHERE id = ?`,
        [
          message.id,
          message.channelId ?? null,
          message.guildId ?? null,
          advanced.session.updatedAt,
          id,
        ],
      );
      if (changes === 0) return yield* new SessionNotFound({ id });
      const after = yield* getRow(db, id);
      return Option.isNone(after) ? yield* new SessionNotFound({ id }) : after.value;
    }),

  findByMessage: (messageId) =>
    first<{ id: string }>(db, `SELECT id FROM ${TABLE} WHERE message_id = ? LIMIT 1`, [
      messageId,
    ]).pipe(Effect.map((row) => Option.fromNullishOr(row?.id))),

  close: (id) =>
    Effect.gen(function* () {
      const changes = yield* run(
        db,
        `UPDATE ${TABLE}
         SET status = 'closed', version = version + 1, updated_at = ?
         WHERE id = ? AND status != 'closed'`,
        [clock(), id],
      );
      if (changes > 0) return;
      const found = yield* getRow(db, id);
      if (Option.isNone(found)) return yield* new SessionNotFound({ id });
    }),

  sweep: (now, options = {}) =>
    Effect.gen(function* () {
      const limit = sessionPageLimit(options.limit);
      const after = options.cursor ?? "";
      const rows = yield* all<{ readonly id: string }>(
        db,
        `SELECT id FROM ${TABLE}
           WHERE (status = 'closed' OR (expires_at IS NOT NULL AND expires_at <= ?))
             AND id > ?
           ORDER BY id
           LIMIT ?`,
        [now, after, limit],
      );
      const ids = rows.map((row) => row.id);
      const last = ids[ids.length - 1];
      if (ids.length === 0) return { removed: 0 };

      const placeholders = ids.map(() => "?").join(", ");
      const removed = yield* run(db, `DELETE FROM ${TABLE} WHERE id IN (${placeholders})`, ids);
      return {
        removed,
        ...(ids.length === limit && last !== undefined ? { cursor: last } : {}),
      };
    }),

  listActive: (options = {}) =>
    Effect.suspend(() => {
      const limit = sessionPageLimit(options.limit);
      const after = options.cursor ?? "";
      return all<Row>(
        db,
        `SELECT ${COLUMNS} FROM ${TABLE}
           WHERE status != 'closed' AND (expires_at IS NULL OR expires_at > ?)
             AND id > ?
           ORDER BY id
           LIMIT ?`,
        [clock(), after, limit],
      ).pipe(
        Effect.flatMap((rows) =>
          Effect.forEach(rows, rowToSession, { concurrency: 1 }).pipe(
            Effect.map((sessions) => {
              const last = sessions[sessions.length - 1];
              return {
                sessions,
                ...(sessions.length === limit && last !== undefined ? { cursor: last.id } : {}),
              };
            }),
          ),
        ),
      );
    }),

  acquire: (id, owner, ttlMs) =>
    Effect.gen(function* () {
      const now = clock();
      const changes = yield* run(
        db,
        `UPDATE ${TABLE}
         SET lease_owner = ?, lease_until = ?
         WHERE id = ?
           AND status != 'closed'
           AND (expires_at IS NULL OR expires_at > ?)
           AND (lease_owner IS NULL OR lease_until IS NULL OR lease_until <= ? OR lease_owner = ?)`,
        [owner, now + ttlMs, id, now, now, owner],
      );
      if (changes > 0) return true;
      const found = yield* getRow(db, id);
      if (Option.isNone(found)) return yield* new SessionNotFound({ id });
      const blocked = checkSessionMutable(found.value, now);
      return blocked === undefined ? false : yield* blocked;
    }),

  renew: (id, owner, ttlMs) =>
    Effect.gen(function* () {
      const now = clock();
      const changes = yield* run(
        db,
        `UPDATE ${TABLE}
         SET lease_until = ?
         WHERE id = ? AND status != 'closed'
           AND (expires_at IS NULL OR expires_at > ?)
           AND lease_owner = ? AND lease_until > ?`,
        [now + ttlMs, id, now, owner, now],
      );
      if (changes > 0) return true;
      const found = yield* getRow(db, id);
      if (Option.isNone(found)) return yield* new SessionNotFound({ id });
      const blocked = checkSessionMutable(found.value, now);
      return blocked === undefined ? false : yield* blocked;
    }),

  release: (id, owner) =>
    run(
      db,
      `UPDATE ${TABLE} SET lease_owner = NULL, lease_until = NULL WHERE id = ? AND lease_owner = ?`,
      [id, owner],
    ).pipe(Effect.asVoid),
});

/** A Layer for an already-open SQLite database. */
export const layerSqlite = (
  db: DatabaseSync,
  options: { readonly migrate?: boolean; readonly clock?: (() => number) | undefined } = {},
): Layer.Layer<MessageSessionStore, SessionStoreError> =>
  Layer.effect(
    MessageSessionStore,
    options.migrate === true
      ? migrateSqlite(db).pipe(Effect.as(sqliteSessionStore(db, options.clock ?? nowMillis)))
      : Effect.succeed(sqliteSessionStore(db, options.clock ?? nowMillis)),
  );

/**
 * Opens, migrates and owns a SQLite database for the lifetime of a scope.
 *
 * Provider layers close the database when the scope ends. Pass this layer to a
 * platform client and it picks the store up from the context, so resumable
 * messages need no separate `openSqlite`/`migrateSqlite`/`sqliteSessionStore`
 * wiring. Migrations run by default; pass `{ migrate: false }` to skip them.
 */
export const layerSqliteFile = (
  filename: string,
  options: {
    readonly migrate?: boolean;
    readonly clock?: (() => number) | undefined;
    readonly busyTimeoutMs?: number | undefined;
  } = {},
): Layer.Layer<MessageSessionStore, SessionStoreError> =>
  Layer.effect(
    MessageSessionStore,
    Effect.acquireRelease(
      Effect.try({
        try: () => openSqlite(filename, options),
        catch: (cause) => fail(`SQLite open failed: ${filename}`, cause),
      }),
      (db) =>
        Effect.sync(() => {
          try {
            db.close();
          } catch {
            // A close failure must not mask the layer's own teardown.
          }
        }),
    ).pipe(
      Effect.flatMap((db) =>
        (options.migrate === false ? Effect.void : migrateSqlite(db)).pipe(
          Effect.as(sqliteSessionStore(db, options.clock ?? nowMillis)),
        ),
      ),
    ),
  );

/** The canonical resource-owning SQLite layer. */
export const layer = (options: {
  readonly filename: string;
  readonly migrate?: boolean;
  readonly clock?: (() => number) | undefined;
  readonly busyTimeoutMs?: number | undefined;
}): Layer.Layer<MessageSessionStore, SessionStoreError> =>
  layerSqliteFile(options.filename, options);

/** A layer for a database whose lifetime the caller owns. */
export const layerFrom = layerSqlite;

/** Raw store construction for tests and advanced wiring. */
export const make = sqliteSessionStore;
