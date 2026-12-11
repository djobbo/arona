import { Effect, Layer, Option, Schema } from "effect";
import { Migrator, SqlClient, Statement } from "effect/sql";
import {
  runAlreadyExists,
  runConflict,
  runNotFound,
  workflowStoreError,
  type WorkflowStoreError,
} from "./error";
import { WorkflowRun, type RunStatus, type StepCursor, type WorkflowRun as Run } from "./run";
import {
  runPageLimit,
  WorkflowRunStore,
  type RunPage,
  type RunPageOptions,
  type RunSweepPage,
  type WorkflowRunStoreShape,
} from "./store";

/** The run table shared by SQLite, D1 and PostgreSQL through `effect/sql`. */
const TABLE = "arona_workflow_runs";
const MIGRATIONS_TABLE = "arona_workflow_migrations";

const COLUMNS = [
  "id",
  "definition",
  "definition_version",
  "version",
  "status",
  "input",
  "context",
  "current_name",
  "current_attempt",
  "current_phase",
  "current_started_at",
  "current_deadline",
  "history",
  "message_id",
  "channel_id",
  "guild_id",
  "owner",
  "created_at",
  "updated_at",
  "expires_at",
  "resolution",
  "failure",
].join(", ");

const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS ${TABLE} (
  id TEXT PRIMARY KEY,
  definition TEXT NOT NULL,
  definition_version INTEGER NOT NULL,
  version INTEGER NOT NULL,
  status TEXT NOT NULL,
  input TEXT NOT NULL,
  context TEXT NOT NULL,
  current_name TEXT,
  current_attempt INTEGER,
  current_phase TEXT,
  current_started_at INTEGER,
  current_deadline INTEGER,
  history TEXT NOT NULL,
  message_id TEXT,
  channel_id TEXT,
  guild_id TEXT,
  owner TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER,
  resolution TEXT,
  failure TEXT
)`;

const CREATE_INDEXES = [
  `CREATE INDEX IF NOT EXISTS ${TABLE}_active ON ${TABLE} (status, updated_at)`,
  `CREATE INDEX IF NOT EXISTS ${TABLE}_due ON ${TABLE} (status, current_deadline, expires_at)`,
  `CREATE INDEX IF NOT EXISTS ${TABLE}_message ON ${TABLE} (message_id)`,
];

const TERMINAL = "'completed', 'failed', 'cancelled'";

const createRuns = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.unsafe(CREATE_TABLE);
  for (const statement of CREATE_INDEXES) yield* sql.unsafe(statement);
});

const workflowMigrations = Migrator.fromRecord({
  "1_workflow_runs": createRuns,
});

const runMigrations = Migrator.make({});

interface Row {
  readonly id: string;
  readonly definition: string;
  readonly definition_version: number;
  readonly version: number;
  readonly status: RunStatus;
  readonly input: string;
  readonly context: string;
  readonly current_name: string | null;
  readonly current_attempt: number | null;
  readonly current_phase: string | null;
  readonly current_started_at: number | null;
  readonly current_deadline: number | null;
  readonly history: string;
  readonly message_id: string | null;
  readonly channel_id: string | null;
  readonly guild_id: string | null;
  readonly owner: string | null;
  readonly created_at: number;
  readonly updated_at: number;
  readonly expires_at: number | null;
  readonly resolution: string | null;
  readonly failure: string | null;
}

const run = <A extends object>(
  statement: Statement.Statement<A>,
  operation: string,
): Effect.Effect<ReadonlyArray<A>, WorkflowStoreError> =>
  Effect.mapError(statement, (cause) =>
    workflowStoreError(`SQL workflow ${operation} failed`, cause),
  );

const parseJson = (text: string, label: string): Effect.Effect<unknown, WorkflowStoreError> =>
  Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(text).pipe(
    Effect.mapError((cause) => workflowStoreError(`SQL workflow ${label} failed to parse`, cause)),
  );

const json = (value: unknown): string => JSON.stringify(value ?? null);

const currentOf = (row: Row): StepCursor | undefined => {
  if (row.current_name === null || row.current_attempt === null) return undefined;
  const phase =
    row.current_phase === "running" || row.current_phase === "waiting"
      ? row.current_phase
      : "ready";
  return {
    name: row.current_name,
    attempt: row.current_attempt,
    phase,
    ...(row.current_started_at === null ? {} : { startedAt: row.current_started_at }),
    ...(row.current_deadline === null ? {} : { deadline: row.current_deadline }),
  };
};

const rowToRun = (row: Row): Effect.Effect<Run, WorkflowStoreError> =>
  Effect.gen(function* () {
    const input = yield* parseJson(row.input, "input");
    const context = yield* parseJson(row.context, "context");
    const history = yield* parseJson(row.history, "history");
    const current = currentOf(row);
    const message =
      row.message_id === null
        ? undefined
        : {
            id: row.message_id,
            ...(row.channel_id === null ? {} : { channelId: row.channel_id }),
            ...(row.guild_id === null ? {} : { guildId: row.guild_id }),
          };
    return yield* Schema.decodeUnknownEffect(WorkflowRun)({
      id: row.id,
      definition: row.definition,
      definitionVersion: row.definition_version,
      version: row.version,
      status: row.status,
      input,
      context,
      ...(current === undefined ? {} : { current }),
      history,
      ...(message === undefined ? {} : { message }),
      ...(row.owner === null ? {} : { owner: row.owner }),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ...(row.expires_at === null ? {} : { expiresAt: row.expires_at }),
      ...(row.resolution === "failed" || row.resolution === "cancelled"
        ? { resolution: row.resolution }
        : {}),
      ...(row.failure === null ? {} : { failure: row.failure }),
    }).pipe(
      Effect.mapError((cause) =>
        workflowStoreError(`SQL workflow row failed to decode: ${row.id}`, cause),
      ),
    );
  });

/**
 * Applies the workflow schema without a transaction.
 *
 * D1 does not support transactions. Every statement is idempotent, so this is
 * safe to call on each cold start.
 */
export const applySqlWorkflowSchema = (
  client: SqlClient.SqlClient,
): Effect.Effect<void, WorkflowStoreError> =>
  Effect.gen(function* () {
    yield* run(client.unsafe(CREATE_TABLE), "migrate");
    for (const statement of CREATE_INDEXES) {
      yield* run(client.unsafe(statement), "migrate");
    }
  });

/** Applies migrations through Effect SQL's `Migrator`. */
export const migrateSqlWorkflowStore = (
  client: SqlClient.SqlClient,
): Effect.Effect<void, WorkflowStoreError> =>
  runMigrations({ loader: workflowMigrations, table: MIGRATIONS_TABLE }).pipe(
    Effect.asVoid,
    Effect.mapError((cause) => workflowStoreError("SQL workflow migration failed", cause)),
    Effect.provideService(SqlClient.SqlClient, client),
  );

/** How a dialect inserts-and-ignores a duplicate primary key. */
export type WorkflowInsertIgnore = "insert-or-ignore" | "on-conflict-do-nothing";

/** Dialect details the shared SQL store cannot infer from Effect SQL. */
export interface WorkflowSqlOptions {
  /**
   * The no-op-on-conflict syntax. SQLite and D1 use `INSERT OR IGNORE`;
   * PostgreSQL uses `ON CONFLICT (id) DO NOTHING`. Defaults to SQLite.
   */
  readonly insertIgnore?: WorkflowInsertIgnore | undefined;
}

/**
 * A workflow run store for any SQL-compatible Effect SQL client.
 *
 * SQLite, D1 and PostgreSQL share compare-and-set, paging and sweep rules from
 * this one implementation. Every statement is a dialect-agnostic tagged
 * template, so the client's compiler chooses `?` or `$n` placeholders.
 */
export const sqlWorkflowRunStore = (
  client: SqlClient.SqlClient,
  options: WorkflowSqlOptions = {},
): WorkflowRunStoreShape => {
  const getRow = (id: string): Effect.Effect<Option.Option<Run>, WorkflowStoreError> =>
    run(
      client<Row>`SELECT ${client.unsafe(COLUMNS)} FROM ${client(TABLE)} WHERE id = ${id}`,
      "get",
    ).pipe(
      Effect.flatMap((rows) =>
        rows[0] === undefined ? Effect.succeedNone : rowToRun(rows[0]).pipe(Effect.asSome),
      ),
    );

  const setClause = (next: Run) => client`
    SET definition = ${next.definition},
        definition_version = ${next.definitionVersion},
        version = ${next.version},
        status = ${next.status},
        input = ${json(next.input)},
        context = ${json(next.context)},
        current_name = ${next.current?.name ?? null},
        current_attempt = ${next.current?.attempt ?? null},
        current_phase = ${next.current?.phase ?? null},
        current_started_at = ${next.current?.startedAt ?? null},
        current_deadline = ${next.current?.deadline ?? null},
        history = ${json(next.history)},
        message_id = ${next.message?.id ?? null},
        channel_id = ${next.message?.channelId ?? null},
        guild_id = ${next.message?.guildId ?? null},
        owner = ${next.owner ?? null},
        updated_at = ${next.updatedAt},
        expires_at = ${next.expiresAt ?? null},
        resolution = ${next.resolution ?? null},
        failure = ${next.failure ?? null}
  `;

  const page = (runs: ReadonlyArray<Run>, cursor: string | undefined): RunPage => ({
    runs,
    ...(cursor === undefined ? {} : { cursor }),
  });

  const listRuns = (
    statement: Statement.Statement<Row>,
    limit: number,
  ): Effect.Effect<RunPage, WorkflowStoreError> =>
    run(statement, "list").pipe(
      Effect.flatMap((rows) =>
        Effect.forEach(rows, rowToRun, { concurrency: 1 }).pipe(
          Effect.map((runs) => {
            const last = runs[runs.length - 1];
            return page(runs, runs.length === limit && last !== undefined ? last.id : undefined);
          }),
        ),
      ),
    );

  return {
    consistency: "strong",
    create: (next) =>
      Effect.gen(function* () {
        const values = client`
          VALUES (
            ${next.id},
            ${next.definition},
            ${next.definitionVersion},
            ${next.version},
            ${next.status},
            ${json(next.input)},
            ${json(next.context)},
            ${next.current?.name ?? null},
            ${next.current?.attempt ?? null},
            ${next.current?.phase ?? null},
            ${next.current?.startedAt ?? null},
            ${next.current?.deadline ?? null},
            ${json(next.history)},
            ${next.message?.id ?? null},
            ${next.message?.channelId ?? null},
            ${next.message?.guildId ?? null},
            ${next.owner ?? null},
            ${next.createdAt},
            ${next.updatedAt},
            ${next.expiresAt ?? null},
            ${next.resolution ?? null},
            ${next.failure ?? null}
          )
        `;
        const inserted = yield* run(
          options.insertIgnore === "on-conflict-do-nothing"
            ? client<{ readonly id: string }>`
                INSERT INTO ${client(TABLE)} (${client.unsafe(COLUMNS)})
                ${values}
                ON CONFLICT (id) DO NOTHING
                RETURNING id
              `
            : client<{ readonly id: string }>`
                INSERT OR IGNORE INTO ${client(TABLE)} (${client.unsafe(COLUMNS)})
                ${values}
                RETURNING id
              `,
          "create",
        );
        if (inserted.length === 0) {
          return yield* runAlreadyExists(next.id);
        }
      }),
    get: getRow,
    update: (id, expectedVersion, apply) =>
      Effect.gen(function* () {
        const found = yield* getRow(id);
        if (Option.isNone(found)) return yield* runNotFound(id);
        if (found.value.version !== expectedVersion) {
          return yield* runConflict(id, expectedVersion, found.value.version);
        }
        const next: Run = {
          ...apply(found.value),
          id: found.value.id,
          version: found.value.version + 1,
        };
        const changed = yield* run(
          client<{ readonly id: string }>`
            UPDATE ${client(TABLE)}
            ${setClause(next)}
            WHERE id = ${id} AND version = ${expectedVersion}
            RETURNING id
          `,
          "update",
        );
        if (changed.length === 0) {
          const after = yield* getRow(id);
          if (Option.isNone(after)) return yield* runNotFound(id);
          return yield* runConflict(id, expectedVersion, after.value.version);
        }
        return next;
      }),
    listActive: (options: RunPageOptions = {}) => {
      const limit = runPageLimit(options.limit);
      return listRuns(
        client<Row>`
          SELECT ${client.unsafe(COLUMNS)} FROM ${client(TABLE)}
          WHERE status NOT IN (${client.unsafe(TERMINAL)}) AND id > ${options.cursor ?? ""}
          ORDER BY id LIMIT ${limit}
        `,
        limit,
      );
    },
    listDue: (now, options: RunPageOptions = {}) => {
      const limit = runPageLimit(options.limit);
      return listRuns(
        client<Row>`
          SELECT ${client.unsafe(COLUMNS)} FROM ${client(TABLE)}
          WHERE status NOT IN (${client.unsafe(TERMINAL)})
            AND (
              (status = 'waiting' AND current_deadline IS NOT NULL AND current_deadline <= ${now})
              OR (expires_at IS NOT NULL AND expires_at <= ${now})
            )
            AND id > ${options.cursor ?? ""}
          ORDER BY id LIMIT ${limit}
        `,
        limit,
      );
    },
    findByMessage: (messageId) =>
      run(
        client<{ readonly id: string }>`
          SELECT id FROM ${client(TABLE)} WHERE message_id = ${messageId} LIMIT 1
        `,
        "findByMessage",
      ).pipe(Effect.map((rows) => Option.fromNullishOr(rows[0]?.id))),
    sweep: (before, options: RunPageOptions = {}) =>
      Effect.gen(function* () {
        const limit = runPageLimit(options.limit);
        const rows = yield* run(
          client<{ readonly id: string }>`
            SELECT id FROM ${client(TABLE)}
            WHERE status IN (${client.unsafe(TERMINAL)})
              AND updated_at <= ${before}
              AND id > ${options.cursor ?? ""}
            ORDER BY id LIMIT ${limit}
          `,
          "sweep",
        );
        const ids = rows.map((row) => row.id);
        const last = ids[ids.length - 1];
        if (ids.length === 0) return { removed: 0 };
        const deleted = yield* run(
          client<{ readonly id: string }>`
            DELETE FROM ${client(TABLE)} WHERE id IN ${client.in(ids)} RETURNING id
          `,
          "sweep",
        );
        return {
          removed: deleted.length,
          ...(ids.length === limit && last !== undefined ? { cursor: last } : {}),
        } satisfies RunSweepPage;
      }),
  };
};

/** Builds the run store for an already-open Effect SQL client. */
export const make = sqlWorkflowRunStore;

/** A layer for an open Effect SQL client, optionally migrating first. */
export const layerFrom = (
  client: SqlClient.SqlClient,
  options: { readonly migrate?: boolean | undefined } & WorkflowSqlOptions = {},
): Layer.Layer<WorkflowRunStore, WorkflowStoreError> =>
  Layer.effect(
    WorkflowRunStore,
    (options.migrate === true ? migrateSqlWorkflowStore(client) : Effect.void).pipe(
      Effect.as(
        sqlWorkflowRunStore(
          client,
          options.insertIgnore === undefined ? {} : { insertIgnore: options.insertIgnore },
        ),
      ),
    ),
  );

/** SQL run store constructors. */
export const SqlStore = {
  make: sqlWorkflowRunStore,
  layerFrom,
  migrate: migrateSqlWorkflowStore,
  applySchema: applySqlWorkflowSchema,
} as const;
