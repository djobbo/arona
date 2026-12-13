import { Effect, Option, Schema } from "effect";
import { Migrator, SqlClient, Statement } from "effect/sql";
import type { SessionStatus } from "../state-machine";
import {
  advanceError,
  advanceSession,
  checkSessionMutable,
  SessionAdvance,
  SessionMutation,
} from "./advance";
import {
  MessageSessionSchema,
  SessionConflict,
  SessionNotFound,
  SessionStoreError,
  sessionAlreadyExists,
  sessionConflict,
  sessionLeaseLost,
  sessionNotFound,
  sessionPageLimit,
  nowMillis,
  storeError,
  type MessageSession,
  type StrongMessageSessionStore,
} from "./schema";

/** The session table shared by the SQLite and D1 stores. */
const TABLE = "arona_message_sessions";
const MIGRATIONS_TABLE = "arona_sql_migrations";
const COLUMNS =
  "id, version, rev, status, component, build, props, state, timers, message_id, channel_id, guild_id, ephemeral, created_at, updated_at, expires_at, last_interaction_id";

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
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER,
  last_interaction_id TEXT
)`;

const CREATE_INDEXES = [
  `CREATE INDEX IF NOT EXISTS ${TABLE}_message ON ${TABLE} (message_id)`,
  `CREATE INDEX IF NOT EXISTS ${TABLE}_active ON ${TABLE} (status, expires_at)`,
];

const ADD_LEASE_OWNER = `ALTER TABLE ${TABLE} ADD COLUMN lease_owner TEXT`;
const ADD_LEASE_UNTIL = `ALTER TABLE ${TABLE} ADD COLUMN lease_until INTEGER`;
const ADD_TIMERS = `ALTER TABLE ${TABLE} ADD COLUMN timers TEXT`;
const ADD_REV = `ALTER TABLE ${TABLE} ADD COLUMN rev INTEGER NOT NULL DEFAULT 0`;

const createSessions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.unsafe(CREATE_TABLE);
  for (const statement of CREATE_INDEXES) yield* sql.unsafe(statement);
});

const addLeases = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql.unsafe<{ readonly name: string }>(`PRAGMA table_info(${TABLE})`);
  const names = new Set(columns.map((column) => column.name));
  if (!names.has("lease_owner")) yield* sql.unsafe(ADD_LEASE_OWNER);
  if (!names.has("lease_until")) yield* sql.unsafe(ADD_LEASE_UNTIL);
});

const addTimers = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql.unsafe<{ readonly name: string }>(`PRAGMA table_info(${TABLE})`);
  const names = new Set(columns.map((column) => column.name));
  if (!names.has("timers")) yield* sql.unsafe(ADD_TIMERS);
});

const addRev = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql.unsafe<{ readonly name: string }>(`PRAGMA table_info(${TABLE})`);
  const names = new Set(columns.map((column) => column.name));
  if (!names.has("rev")) yield* sql.unsafe(ADD_REV);
});

const sessionMigrations = Migrator.fromRecord({
  "1_message_sessions": createSessions,
  "2_session_leases": addLeases,
  "3_session_timers": addTimers,
  "4_session_rev": addRev,
});

const runSessionMigrations = Migrator.make({});

interface Row {
  readonly id: string;
  readonly version: number;
  readonly rev: number;
  readonly status: SessionStatus;
  readonly component: string;
  readonly build: string;
  readonly props: string;
  readonly state: string | null;
  readonly timers: string | null;
  readonly message_id: string | null;
  readonly channel_id: string | null;
  readonly guild_id: string | null;
  readonly ephemeral: number;
  readonly created_at: number;
  readonly updated_at: number;
  readonly expires_at: number | null;
  readonly last_interaction_id: string | null;
}

const fail = (message: string, cause: unknown): SessionStoreError => storeError(message, cause);

const run = <A extends object>(
  statement: Statement.Statement<A>,
  operation: string,
): Effect.Effect<ReadonlyArray<A>, SessionStoreError> =>
  Effect.mapError(statement, (cause) => fail(`SQL session ${operation} failed`, cause));

const parseJson = (text: string, label: string): Effect.Effect<unknown, SessionStoreError> =>
  Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(text).pipe(
    Effect.mapError((cause) => fail(`SQL ${label} failed to parse`, cause)),
  );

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
    const props = yield* parseJson(row.props, "props");
    const state =
      row.state === null || row.state === "" ? undefined : yield* parseJson(row.state, "state");
    const timers =
      row.timers === null || row.timers === "" ? undefined : yield* parseJson(row.timers, "timers");
    return yield* Schema.decodeUnknownEffect(MessageSessionSchema)({
      id: row.id,
      version: row.version,
      status: row.status,
      component: row.component,
      build: row.build,
      props,
      state,
      timers,
      ...(message === undefined ? {} : { message }),
      ephemeral: row.ephemeral === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ...(row.expires_at === null ? {} : { expiresAt: row.expires_at }),
      ...(row.last_interaction_id === null ? {} : { lastInteractionId: row.last_interaction_id }),
    }).pipe(Effect.mapError((cause) => fail(`SQL session row failed to decode: ${row.id}`, cause)));
  });

const encodedState = (session: MessageSession): string | null =>
  session.state === undefined ? null : JSON.stringify(session.state);

const encodedTimers = (session: MessageSession): string | null =>
  session.timers === undefined ? null : JSON.stringify(session.timers);

const messageField = (session: MessageSession, key: "id" | "channelId" | "guildId"): unknown =>
  session.message?.[key] ?? null;

const optional = (value: unknown): unknown => value ?? null;

/**
 * Applies the session migrations through Effect SQL's `Migrator`.
 *
 * The migrations are supplied as effects rather than files, so a binding
 * without a filesystem can still use the migrator. Once a client supports
 * transactions, `Migrator` records each migration atomically.
 */
export const migrateSqlSessionStore = (
  client: SqlClient.SqlClient,
): Effect.Effect<void, SessionStoreError> =>
  runSessionMigrations({ loader: sessionMigrations, table: MIGRATIONS_TABLE }).pipe(
    Effect.asVoid,
    Effect.mapError((cause) => fail("SQL session migration failed", cause)),
    Effect.provideService(SqlClient.SqlClient, client),
  );

/**
 * Applies the schema without a transaction.
 *
 * D1 does not support transactions, and `Migrator` currently infers
 * transactionality from the dialect. Use this until `Migrator` can be told
 * that a client must run without a transaction. Every statement is
 * idempotent, so a repeated run is safe.
 */
export const applySqlSessionSchema = (
  client: SqlClient.SqlClient,
): Effect.Effect<void, SessionStoreError> =>
  Effect.gen(function* () {
    yield* run(client.unsafe(CREATE_TABLE), "migrate");
    for (const statement of CREATE_INDEXES) {
      yield* run(client.unsafe(statement), "migrate");
    }
    const columns = yield* run(
      client.unsafe<{ readonly name: string }>(`PRAGMA table_info(${TABLE})`),
      "table info",
    );
    const names = new Set(columns.map((column) => column.name));
    if (!names.has("lease_owner")) {
      yield* run(client.unsafe(ADD_LEASE_OWNER), "migrate");
    }
    if (!names.has("lease_until")) {
      yield* run(client.unsafe(ADD_LEASE_UNTIL), "migrate");
    }
    if (!names.has("timers")) {
      yield* run(client.unsafe(ADD_TIMERS), "migrate");
    }
    if (!names.has("rev")) {
      yield* run(client.unsafe(ADD_REV), "migrate");
    }
  });

/** How a dialect inserts-and-ignores a duplicate primary key. */
export type SessionInsertIgnore = "insert-or-ignore" | "on-conflict-do-nothing";

/** Dialect details the shared SQL store cannot infer from Effect SQL. */
export interface SessionSqlOptions {
  /**
   * The no-op-on-conflict syntax. SQLite and D1 use `INSERT OR IGNORE`;
   * PostgreSQL uses `ON CONFLICT (id) DO NOTHING`. Defaults to SQLite.
   */
  readonly insertIgnore?: SessionInsertIgnore | undefined;
}

/**
 * The session store for a SQL-compatible Effect SQL client.
 *
 * SQLite, D1 and PostgreSQL share compare-and-swap, pagination and lease rules
 * from this one implementation. Every statement is a dialect-agnostic tagged
 * template, so the client's compiler chooses `?` or `$n` placeholders.
 */
export const sqlSessionStore = (
  client: SqlClient.SqlClient,
  clock: () => number = nowMillis,
  options: SessionSqlOptions = {},
): StrongMessageSessionStore => {
  const getRowRecord = (id: string): Effect.Effect<Option.Option<Row>, SessionStoreError> =>
    run(
      client<Row>`SELECT ${client.unsafe(COLUMNS)} FROM ${client(TABLE)} WHERE id = ${id}`,
      "get",
    ).pipe(Effect.map((rows) => Option.fromNullishOr(rows[0])));

  const getRow = (id: string): Effect.Effect<Option.Option<MessageSession>, SessionStoreError> =>
    getRowRecord(id).pipe(
      Effect.flatMap((found) =>
        Option.isNone(found) ? Effect.succeedNone : rowToSession(found.value).pipe(Effect.asSome),
      ),
    );

  const conflictOrMissing = (
    id: string,
    expected: number,
  ): Effect.Effect<never, SessionStoreError | SessionNotFound | SessionConflict> =>
    Effect.gen(function* () {
      const found = yield* getRow(id);
      if (Option.isNone(found)) return yield* sessionNotFound(id);
      return yield* sessionConflict(id, expected, found.value.version);
    });

  const updatedRow = (
    id: string,
  ): Effect.Effect<MessageSession, SessionNotFound | SessionStoreError> =>
    getRow(id).pipe(Effect.flatMap((found) => Effect.fromOption(found, () => sessionNotFound(id))));

  /**
   * The shared tail of `acquire` and `renew`: a conditional UPDATE that changed
   * no row is either a plain "lease is held" (`false`) or a missing, closed or
   * expired session, which is reported as the matching error.
   */
  const leaseDenied = (id: string, now: number) =>
    Effect.gen(function* () {
      const found = yield* getRow(id);
      if (Option.isNone(found)) return yield* sessionNotFound(id);
      const blocked = checkSessionMutable(found.value, now);
      return blocked === undefined ? false : yield* blocked;
    });

  const setClause = (next: MessageSession) => client`
    SET version = ${next.version},
        rev = rev + 1,
        status = ${next.status},
        component = ${next.component},
        build = ${next.build},
        props = ${JSON.stringify(next.props ?? null)},
        state = ${encodedState(next)},
        timers = ${encodedTimers(next)},
        message_id = ${messageField(next, "id")},
        channel_id = ${messageField(next, "channelId")},
        guild_id = ${messageField(next, "guildId")},
        ephemeral = ${next.ephemeral ? 1 : 0},
        updated_at = ${next.updatedAt},
        expires_at = ${optional(next.expiresAt)},
        last_interaction_id = ${optional(next.lastInteractionId)}
  `;

  return {
    consistency: "strong",
    create: (session) =>
      Effect.gen(function* () {
        const row = client`
          VALUES (
            ${session.id},
            ${session.version},
            0,
            ${session.status},
            ${session.component},
            ${session.build},
            ${JSON.stringify(session.props ?? null)},
            ${encodedState(session)},
            ${encodedTimers(session)},
            ${messageField(session, "id")},
            ${messageField(session, "channelId")},
            ${messageField(session, "guildId")},
            ${session.ephemeral ? 1 : 0},
            ${session.createdAt},
            ${session.updatedAt},
            ${optional(session.expiresAt)},
            ${optional(session.lastInteractionId)}
          )
        `;
        const inserted = yield* run(
          options.insertIgnore === "on-conflict-do-nothing"
            ? client`
                INSERT INTO ${client(TABLE)}
                  (${client.unsafe(COLUMNS)})
                ${row}
                ON CONFLICT (id) DO NOTHING
                RETURNING id
              `
            : client`
                INSERT OR IGNORE INTO ${client(TABLE)}
                  (${client.unsafe(COLUMNS)})
                ${row}
                RETURNING id
              `,
          "create",
        );
        if (inserted.length === 0) {
          return yield* sessionAlreadyExists(session.id);
        }
      }),

    get: (id) => getRow(id),

    update: (id, expectedVersion, update, leaseOwner) =>
      Effect.gen(function* () {
        const now = clock();
        const found = yield* getRowRecord(id);
        if (Option.isNone(found)) return yield* sessionNotFound(id);
        const current = yield* rowToSession(found.value);
        const rev = found.value.rev;
        const blocked = checkSessionMutable(current, now);
        if (blocked !== undefined) return yield* blocked;
        if (current.version !== expectedVersion) {
          return yield* sessionConflict(id, expectedVersion, current.version);
        }
        const advanced = advanceSession(current, SessionMutation.update({ now, update }));
        if (!SessionAdvance.$is("ok")(advanced)) return yield* advanceError(id, advanced);
        const next = advanced.session;
        const changed =
          leaseOwner === undefined
            ? yield* run(
                client`
                  UPDATE ${client(TABLE)}
                  ${setClause(next)}
                  WHERE id = ${id} AND version = ${expectedVersion} AND rev = ${rev}
                  RETURNING id
                `,
                "update",
              )
            : yield* run(
                client`
                  UPDATE ${client(TABLE)}
                  ${setClause(next)}
                  WHERE id = ${id}
                    AND version = ${expectedVersion}
                    AND rev = ${rev}
                    AND lease_owner = ${leaseOwner}
                    AND lease_until > ${now}
                  RETURNING id
                `,
                "update",
              );
        if (changed.length === 0) {
          if (leaseOwner !== undefined) {
            const after = yield* getRowRecord(id);
            if (
              Option.isSome(after) &&
              after.value.version === expectedVersion &&
              after.value.rev === rev
            ) {
              return yield* sessionLeaseLost(id, leaseOwner);
            }
          }
          return yield* conflictOrMissing(id, expectedVersion);
        }
        return next;
      }),

    setState: (id, expectedVersion, state) =>
      Effect.gen(function* () {
        const found = yield* getRowRecord(id);
        if (Option.isNone(found)) return yield* sessionNotFound(id);
        const current = yield* rowToSession(found.value);
        const advanced = advanceSession(current, SessionMutation.setState({ now: clock(), state }));
        if (!SessionAdvance.$is("ok")(advanced)) return yield* advanceError(id, advanced);
        const changed = yield* run(
          client`
            UPDATE ${client(TABLE)}
            SET state = ${encodedState(advanced.session)},
                status = ${advanced.session.status},
                rev = rev + 1,
                updated_at = ${advanced.session.updatedAt}
            WHERE id = ${id} AND version = ${expectedVersion} AND rev = ${found.value.rev}
            RETURNING id
          `,
          "setState",
        );
        if (changed.length === 0) return yield* conflictOrMissing(id, expectedVersion);
        return yield* updatedRow(id);
      }),

    attachMessage: (id, message) =>
      Effect.gen(function* () {
        const found = yield* getRowRecord(id);
        if (Option.isNone(found)) return yield* sessionNotFound(id);
        const current = yield* rowToSession(found.value);
        const advanced = advanceSession(
          current,
          SessionMutation.attachMessage({ now: clock(), message }),
        );
        if (!SessionAdvance.$is("ok")(advanced)) return yield* advanceError(id, advanced);
        const changed = yield* run(
          client`
            UPDATE ${client(TABLE)}
            SET message_id = ${message.id},
                channel_id = ${optional(message.channelId)},
                guild_id = ${optional(message.guildId)},
                rev = rev + 1,
                updated_at = ${advanced.session.updatedAt}
            WHERE id = ${id} AND rev = ${found.value.rev}
            RETURNING id
          `,
          "attachMessage",
        );
        if (changed.length === 0) return yield* conflictOrMissing(id, found.value.version);
        return yield* updatedRow(id);
      }),

    findByMessage: (messageId) =>
      run(
        client<{ readonly id: string }>`
          SELECT id FROM ${client(TABLE)} WHERE message_id = ${messageId} LIMIT 1
        `,
        "findByMessage",
      ).pipe(Effect.map((rows) => Option.fromNullishOr(rows[0]?.id))),

    close: (id) =>
      Effect.gen(function* () {
        const changed = yield* run(
          client`
            UPDATE ${client(TABLE)}
            SET status = 'closed', version = version + 1, rev = rev + 1, updated_at = ${clock()}
            WHERE id = ${id} AND status != 'closed'
            RETURNING id
          `,
          "close",
        );
        if (changed.length > 0) return;
        const found = yield* getRow(id);
        if (Option.isNone(found)) return yield* sessionNotFound(id);
      }),

    sweep: (now, options = {}) =>
      Effect.gen(function* () {
        const limit = sessionPageLimit(options.limit);
        const after = options.cursor ?? "";
        const rows = yield* run(
          client<{ readonly id: string }>`
            SELECT id FROM ${client(TABLE)}
              WHERE (status = 'closed' OR (expires_at IS NOT NULL AND expires_at <= ${now}))
                AND id > ${after}
              ORDER BY id
              LIMIT ${limit}
          `,
          "sweep",
        );
        const ids = rows.map((row) => row.id);
        const last = ids[ids.length - 1];
        if (ids.length === 0) return { removed: 0 };

        const deleted = yield* run(
          client`DELETE FROM ${client(TABLE)} WHERE id IN ${client.in(ids)} RETURNING id`,
          "sweep",
        );
        return {
          removed: deleted.length,
          ...(ids.length === limit && last !== undefined ? { cursor: last } : {}),
        };
      }),

    listActive: (options = {}) =>
      Effect.suspend(() => {
        const limit = sessionPageLimit(options.limit);
        const after = options.cursor ?? "";
        return run(
          client<Row>`
            SELECT ${client.unsafe(COLUMNS)} FROM ${client(TABLE)}
              WHERE status != 'closed' AND (expires_at IS NULL OR expires_at > ${clock()})
                AND id > ${after}
              ORDER BY id
              LIMIT ${limit}
          `,
          "listActive",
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
        const changed = yield* run(
          client`
            UPDATE ${client(TABLE)}
            SET lease_owner = ${owner}, lease_until = ${now + ttlMs}
            WHERE id = ${id}
              AND status != 'closed'
              AND (expires_at IS NULL OR expires_at > ${now})
              AND (lease_owner IS NULL OR lease_until IS NULL OR lease_until <= ${now} OR lease_owner = ${owner})
            RETURNING id
          `,
          "acquire",
        );
        if (changed.length > 0) return true;
        return yield* leaseDenied(id, now);
      }),

    renew: (id, owner, ttlMs) =>
      Effect.gen(function* () {
        const now = clock();
        const changed = yield* run(
          client`
            UPDATE ${client(TABLE)}
            SET lease_until = ${now + ttlMs}
            WHERE id = ${id}
              AND status != 'closed'
              AND (expires_at IS NULL OR expires_at > ${now})
              AND lease_owner = ${owner}
              AND lease_until > ${now}
            RETURNING id
          `,
          "renew",
        );
        if (changed.length > 0) return true;
        return yield* leaseDenied(id, now);
      }),

    release: (id, owner) =>
      run(
        client`
          UPDATE ${client(TABLE)}
          SET lease_owner = NULL, lease_until = NULL
          WHERE id = ${id} AND lease_owner = ${owner}
          RETURNING id
        `,
        "release",
      ).pipe(Effect.asVoid),
  };
};
