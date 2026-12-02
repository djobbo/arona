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
import type { D1DatabaseLike, D1ResultLike, D1StatementLike } from "./types";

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

const fail = (message: string, cause: unknown): SessionStoreError =>
  new SessionStoreError({ message, cause });

const changesOf = (result: D1ResultLike): number =>
  result.meta?.changes ?? result.meta?.rows_written ?? 0;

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
      catch: (cause) => fail(`D1 props failed to parse: ${row.id}`, cause),
    });
    const state =
      row.state === null || row.state === ""
        ? undefined
        : yield* Effect.try({
            try: () => JSON.parse(row.state as string),
            catch: (cause) => fail(`D1 state failed to parse: ${row.id}`, cause),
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
    }).pipe(Effect.mapError((cause) => fail(`D1 session row failed to decode: ${row.id}`, cause)));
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

const run = (db: D1DatabaseLike, query: string): Effect.Effect<D1ResultLike, SessionStoreError> =>
  Effect.tryPromise({
    try: () => db.prepare(query).run(),
    catch: (cause) => fail(`D1 run failed: ${query}`, cause),
  });

const runBound = (
  db: D1DatabaseLike,
  query: string,
  values: ReadonlyArray<unknown>,
): Effect.Effect<D1ResultLike, SessionStoreError> =>
  Effect.tryPromise({
    try: () =>
      db
        .prepare(query)
        .bind(...values)
        .run(),
    catch: (cause) => fail(`D1 run failed: ${query}`, cause),
  });

const first = <T>(
  db: D1DatabaseLike,
  query: string,
  values: ReadonlyArray<unknown> = [],
): Effect.Effect<T | null, SessionStoreError> =>
  Effect.tryPromise({
    try: () => {
      const statement: D1StatementLike = db.prepare(query);
      return values.length === 0 ? statement.first<T>() : statement.bind(...values).first<T>();
    },
    catch: (cause) => fail(`D1 first failed: ${query}`, cause),
  });

const all = <T>(
  db: D1DatabaseLike,
  query: string,
  values: ReadonlyArray<unknown> = [],
): Effect.Effect<ReadonlyArray<T>, SessionStoreError> =>
  Effect.tryPromise({
    try: () => {
      const statement: D1StatementLike = db.prepare(query);
      return (values.length === 0 ? statement.all<T>() : statement.bind(...values).all<T>()).then(
        (result) => result.results ?? [],
      );
    },
    catch: (cause) => fail(`D1 all failed: ${query}`, cause),
  });

const getRow = (
  db: D1DatabaseLike,
  id: string,
): Effect.Effect<Option.Option<MessageSession>, SessionStoreError> =>
  first<Row>(db, `SELECT ${COLUMNS} FROM ${TABLE} WHERE id = ?`, [id]).pipe(
    Effect.flatMap((row) =>
      row === null
        ? Effect.succeed(Option.none<MessageSession>())
        : rowToSession(row).pipe(Effect.asSome),
    ),
  );

const conflictOrMissing = (
  db: D1DatabaseLike,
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

/** Applies the store schema. Alchemy can apply this at deploy instead. */
export const migrateD1 = (db: D1DatabaseLike): Effect.Effect<void, SessionStoreError> =>
  Effect.gen(function* () {
    yield* Effect.forEach(DDL, (statement) => run(db, statement).pipe(Effect.asVoid), {
      discard: true,
    });
    const columns = yield* all<{ readonly name: string }>(db, `PRAGMA table_info(${TABLE})`);
    const names = new Set(columns.map((column) => column.name));
    if (!names.has("lease_owner")) {
      yield* run(db, `ALTER TABLE ${TABLE} ADD COLUMN lease_owner TEXT`).pipe(Effect.asVoid);
    }
    if (!names.has("lease_until")) {
      yield* run(db, `ALTER TABLE ${TABLE} ADD COLUMN lease_until INTEGER`).pipe(Effect.asVoid);
    }
  });

/** The D1-backed session store for an existing database. */
export const d1SessionStore = (
  db: D1DatabaseLike,
  clock: () => number = nowMillis,
): MessageSessionStoreShape => ({
  create: (session) =>
    runBound(
      db,
      `INSERT OR IGNORE INTO ${TABLE} (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      valuesOf(session),
    ).pipe(
      Effect.flatMap((result) =>
        changesOf(result) === 0
          ? Effect.fail(new SessionAlreadyExists({ id: session.id }))
          : Effect.void,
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
      const result = yield* runBound(
        db,
        `UPDATE ${TABLE}
         SET version = ?, status = ?, component = ?, build = ?, props = ?, state = ?,
             message_id = ?, channel_id = ?, guild_id = ?, ephemeral = ?, updated_at = ?,
             expires_at = ?, last_interaction_id = ?
         WHERE id = ? AND version = ?${leaseSql}`,
        [...mutableValues(next), id, expectedVersion, ...leaseParams],
      );
      if (changesOf(result) === 0) {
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
      const result = yield* runBound(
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
      if (changesOf(result) === 0) return yield* conflictOrMissing(db, id, expectedVersion);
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
      const result = yield* runBound(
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
      if (changesOf(result) === 0) return yield* new SessionNotFound({ id });
      const after = yield* getRow(db, id);
      return Option.isNone(after) ? yield* new SessionNotFound({ id }) : after.value;
    }),

  findByMessage: (messageId) =>
    first<{ id: string }>(db, `SELECT id FROM ${TABLE} WHERE message_id = ? LIMIT 1`, [
      messageId,
    ]).pipe(Effect.map((row) => Option.fromNullishOr(row?.id))),

  close: (id) =>
    Effect.gen(function* () {
      const result = yield* runBound(
        db,
        `UPDATE ${TABLE}
         SET status = 'closed', version = version + 1, updated_at = ?
         WHERE id = ? AND status != 'closed'`,
        [clock(), id],
      );
      if (changesOf(result) > 0) return;
      const found = yield* getRow(db, id);
      if (Option.isNone(found)) return yield* new SessionNotFound({ id });
      // Already closed: close is idempotent.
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
      const result = yield* runBound(db, `DELETE FROM ${TABLE} WHERE id IN (${placeholders})`, ids);
      return {
        removed: changesOf(result),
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
      const result = yield* runBound(
        db,
        `UPDATE ${TABLE}
         SET lease_owner = ?, lease_until = ?
         WHERE id = ?
           AND status != 'closed'
           AND (expires_at IS NULL OR expires_at > ?)
           AND (lease_owner IS NULL OR lease_until IS NULL OR lease_until <= ? OR lease_owner = ?)`,
        [owner, now + ttlMs, id, now, now, owner],
      );
      if (changesOf(result) > 0) return true;
      const found = yield* getRow(db, id);
      if (Option.isNone(found)) return yield* new SessionNotFound({ id });
      const blocked = checkSessionMutable(found.value, now);
      return blocked === undefined ? false : yield* blocked;
    }),

  renew: (id, owner, ttlMs) =>
    Effect.gen(function* () {
      const now = clock();
      const result = yield* runBound(
        db,
        `UPDATE ${TABLE}
         SET lease_until = ?
         WHERE id = ? AND status != 'closed'
           AND (expires_at IS NULL OR expires_at > ?)
           AND lease_owner = ? AND lease_until > ?`,
        [now + ttlMs, id, now, owner, now],
      );
      if (changesOf(result) > 0) return true;
      const found = yield* getRow(db, id);
      if (Option.isNone(found)) return yield* new SessionNotFound({ id });
      const blocked = checkSessionMutable(found.value, now);
      return blocked === undefined ? false : yield* blocked;
    }),

  release: (id, owner) =>
    runBound(
      db,
      `UPDATE ${TABLE} SET lease_owner = NULL, lease_until = NULL WHERE id = ? AND lease_owner = ?`,
      [id, owner],
    ).pipe(Effect.asVoid),
});

/** A Layer for the D1-backed store. */
export const layerD1 = (
  db: D1DatabaseLike,
  options: { readonly migrate?: boolean; readonly clock?: (() => number) | undefined } = {},
): Layer.Layer<MessageSessionStore, SessionStoreError> => {
  const store = () => d1SessionStore(db, options.clock ?? nowMillis);
  return Layer.effect(
    MessageSessionStore,
    options.migrate === false ? Effect.succeed(store()) : migrateD1(db).pipe(Effect.as(store())),
  );
};

/** The canonical D1 namespace layer. */
export const layer = layerD1;

/** A caller-owned D1 binding layer. */
export const layerFrom = layerD1;
