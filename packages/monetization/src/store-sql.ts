import { Effect, Layer, Option, Schema } from "effect";
import { SqlClient, SqlError, type Statement } from "effect/sql";
import { resolveEntitlements } from "./entitlement";
import { GrantConflict, StoreError, TrialConflict } from "./errors";
import type {
  EndTrialInput,
  Grant,
  GrantInput,
  Plan,
  RevokeGrantByKeyInput,
  RevokeGrantInput,
  Sku,
  Trial,
  TrialInput,
} from "./schema";
import {
  EntitlementRef,
  Grant as GrantSchema,
  GrantSource,
  GrantStatus,
  Plan as PlanSchema,
  Sku as SkuSchema,
  Trial as TrialSchema,
  trialIdFor,
} from "./schema";
import { EntitlementStore, type SweepResult } from "./store";

const PLANS = "arona_monetization_plans";
const SKUS = "arona_monetization_skus";
const GRANTS = "arona_monetization_grants";
const TRIALS = "arona_monetization_trials";
const EVENTS = "arona_monetization_events";

const DDL = [
  `CREATE TABLE IF NOT EXISTS ${PLANS} (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ${SKUS} (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ${GRANTS} (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    subject TEXT NOT NULL,
    plan_id TEXT,
    entitlements TEXT NOT NULL,
    source TEXT NOT NULL,
    status TEXT NOT NULL,
    granted_at INTEGER NOT NULL,
    expires_at INTEGER,
    revoked_at INTEGER,
    metadata TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS ${GRANTS}_subject ON ${GRANTS} (subject, status)`,
  `CREATE TABLE IF NOT EXISTS ${TRIALS} (
    id TEXT PRIMARY KEY,
    subject TEXT NOT NULL,
    plan_id TEXT NOT NULL,
    entitlements TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    ended_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS ${TRIALS}_subject ON ${TRIALS} (subject)`,
  `CREATE TABLE IF NOT EXISTS ${EVENTS} (
    id TEXT PRIMARY KEY,
    recorded_at INTEGER NOT NULL
  )`,
];

interface PlanRow {
  readonly id: string;
  readonly data: string;
}

interface GrantRow {
  readonly id: string;
  readonly idempotency_key: string;
  readonly subject: string;
  readonly plan_id: string | null;
  readonly entitlements: string;
  readonly source: string;
  readonly status: string;
  readonly granted_at: number;
  readonly expires_at: number | null;
  readonly revoked_at: number | null;
  readonly metadata: string | null;
}

interface TrialRow {
  readonly id: string;
  readonly subject: string;
  readonly plan_id: string;
  readonly entitlements: string;
  readonly started_at: number;
  readonly expires_at: number;
  readonly ended_at: number | null;
}

const storeError = (message: string, cause: SqlError.SqlError): StoreError =>
  new StoreError({
    message,
    cause,
    code: "monetization/store",
    repair: "Check the store connection and retry the operation.",
  });

const bareStoreError = (message: string): StoreError =>
  new StoreError({
    message,
    code: "monetization/store",
    repair: "Retry the operation; a concurrent writer changed the row.",
  });

const decodeError = (message: string, cause: Schema.SchemaError): StoreError =>
  new StoreError({
    message,
    code: "monetization/store",
    repair: "Check that the stored rows were written by this package.",
    cause,
  });

const run = <A extends object>(
  statement: Statement.Statement<A>,
  operation: string,
): Effect.Effect<ReadonlyArray<A>, StoreError> =>
  Effect.mapError(statement, (cause) => storeError(`SQL ${operation} failed`, cause));

const encodeEntitlements = (entitlements: ReadonlyArray<EntitlementRef>): string =>
  Schema.encodeSync(Schema.fromJsonString(Schema.Array(EntitlementRef)))(entitlements);

const decodeEntitlements = (
  text: string,
  label: string,
): Effect.Effect<ReadonlyArray<EntitlementRef>, StoreError> =>
  Schema.decodeEffect(Schema.fromJsonString(Schema.Array(EntitlementRef)))(text).pipe(
    Effect.mapError((cause) => decodeError(`SQL ${label} entitlements failed to decode`, cause)),
  );

const encodePlan = (plan: Plan): string =>
  Schema.encodeSync(Schema.fromJsonString(PlanSchema))(plan);

const decodePlan = (row: PlanRow): Effect.Effect<Plan, StoreError> =>
  Schema.decodeEffect(Schema.fromJsonString(PlanSchema))(row.data).pipe(
    Effect.mapError((cause) => decodeError(`SQL plan ${row.id} failed to decode`, cause)),
  );

const encodeSku = (sku: Sku): string => Schema.encodeSync(Schema.fromJsonString(SkuSchema))(sku);

const decodeSku = (row: PlanRow): Effect.Effect<Sku, StoreError> =>
  Schema.decodeEffect(Schema.fromJsonString(SkuSchema))(row.data).pipe(
    Effect.mapError((cause) => decodeError(`SQL SKU ${row.id} failed to decode`, cause)),
  );

const decodeMetadata = (
  text: string | null,
  label: string,
): Effect.Effect<Readonly<Record<string, string>> | undefined, StoreError> =>
  text === null
    ? Effect.undefined
    : Schema.decodeEffect(Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)))(
        text,
      ).pipe(
        Effect.mapError((cause) => decodeError(`SQL ${label} metadata failed to decode`, cause)),
      );

const encodeMetadata = (metadata: Readonly<Record<string, string>> | undefined): string | null =>
  metadata === undefined
    ? null
    : Schema.encodeSync(Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)))(
        metadata,
      );

const optional = <A>(value: A | undefined): A | null => value ?? null;

const rowToGrant = (row: GrantRow): Effect.Effect<Grant, StoreError> =>
  Effect.gen(function* () {
    const entitlements = yield* decodeEntitlements(row.entitlements, `grant ${row.id}`);
    const metadata = yield* decodeMetadata(row.metadata, `grant ${row.id}`);
    const source = yield* Schema.decodeUnknownEffect(GrantSource)(row.source).pipe(
      Effect.mapError((cause) => decodeError(`SQL grant row ${row.id} source`, cause)),
    );
    const status = yield* Schema.decodeUnknownEffect(GrantStatus)(row.status).pipe(
      Effect.mapError((cause) => decodeError(`SQL grant row ${row.id} status`, cause)),
    );
    return yield* Schema.decodeEffect(GrantSchema)({
      id: row.id,
      idempotencyKey: row.idempotency_key,
      subject: row.subject,
      entitlements,
      source,
      status,
      grantedAt: row.granted_at,
      ...(row.plan_id === null ? {} : { planId: row.plan_id }),
      ...(row.expires_at === null ? {} : { expiresAt: row.expires_at }),
      ...(row.revoked_at === null ? {} : { revokedAt: row.revoked_at }),
      ...(metadata === undefined ? {} : { metadata }),
    }).pipe(
      Effect.mapError((cause) => decodeError(`SQL grant row ${row.id} failed to decode`, cause)),
    );
  });

const rowToTrial = (row: TrialRow): Effect.Effect<Trial, StoreError> =>
  Effect.gen(function* () {
    const entitlements = yield* decodeEntitlements(row.entitlements, `trial ${row.id}`);
    return yield* Schema.decodeEffect(TrialSchema)({
      id: row.id,
      subject: row.subject,
      planId: row.plan_id,
      entitlements,
      startedAt: row.started_at,
      expiresAt: row.expires_at,
      ...(row.ended_at === null ? {} : { endedAt: row.ended_at }),
    }).pipe(
      Effect.mapError((cause) => decodeError(`SQL trial row ${row.id} failed to decode`, cause)),
    );
  });

const grantConflict = (input: GrantInput, existing: Grant): GrantConflict =>
  new GrantConflict({
    message: `Idempotency key ${input.idempotencyKey} belongs to ${existing.subject}`,
    idempotencyKey: input.idempotencyKey,
    subject: input.subject,
    existingSubject: existing.subject,
    code: "monetization/grant-conflict",
    repair: "Use one idempotency key per provider subscription and subject pair.",
  });

const trialConflict = (input: TrialInput, existing: Trial): TrialConflict =>
  new TrialConflict({
    message: `Trial ${existing.id} already exists for ${input.subject}/${input.planId}`,
    subject: input.subject,
    planId: input.planId,
    code: "monetization/trial-conflict",
    repair: "Use one trial per subject and plan, or end the existing trial first.",
  });

/** Applies every table and index. Safe to run on every startup. */
export const migrateSqlEntitlementStore = (
  client: SqlClient.SqlClient,
): Effect.Effect<void, StoreError> =>
  Effect.gen(function* () {
    for (const statement of DDL) {
      yield* run(client.unsafe(statement), "migrate");
    }
  });

/**
 * A store for any Effect SQL client.
 *
 * Queries use driver-managed templates, so the same implementation works with
 * SQLite, D1, and Postgres without importing a driver here.
 */
export const sqlEntitlementStore = (client: SqlClient.SqlClient): EntitlementStore["Service"] => {
  const getGrantRow = (id: string): Effect.Effect<Option.Option<Grant>, StoreError> =>
    run(client<GrantRow>`SELECT * FROM ${client(GRANTS)} WHERE id = ${id}`, "get grant").pipe(
      Effect.flatMap((rows) =>
        rows[0] === undefined ? Effect.succeedNone : rowToGrant(rows[0]).pipe(Effect.asSome),
      ),
    );

  const getGrantRowByKey = (key: string): Effect.Effect<Option.Option<Grant>, StoreError> =>
    run(
      client<GrantRow>`SELECT * FROM ${client(GRANTS)} WHERE idempotency_key = ${key}`,
      "get grant by key",
    ).pipe(
      Effect.flatMap((rows) =>
        rows[0] === undefined ? Effect.succeedNone : rowToGrant(rows[0]).pipe(Effect.asSome),
      ),
    );

  const revokeById = (
    subject: string,
    grantId: string,
    revokedAt: number,
  ): Effect.Effect<Option.Option<Grant>, StoreError | GrantConflict> =>
    Effect.gen(function* () {
      const updated = yield* run(
        client<GrantRow>`
          UPDATE ${client(GRANTS)}
          SET status = 'revoked', revoked_at = ${revokedAt}
          WHERE id = ${grantId} AND subject = ${subject} AND status = 'active'
          RETURNING *
        `,
        "revoke grant",
      );
      const first = updated[0];
      if (first !== undefined) return Option.some(yield* rowToGrant(first));
      const existing = yield* getGrantRow(grantId);
      if (Option.isNone(existing)) return Option.none<Grant>();
      if (existing.value.subject !== subject) {
        return yield* new GrantConflict({
          message: `Grant ${existing.value.id} belongs to ${existing.value.subject}`,
          idempotencyKey: existing.value.idempotencyKey,
          subject,
          existingSubject: existing.value.subject,
          code: "monetization/grant-conflict",
          repair: "Check the subject before revoking a grant.",
        });
      }
      return Option.some(existing.value);
    });

  const grant = (input: GrantInput): Effect.Effect<Grant, StoreError | GrantConflict> =>
    Effect.gen(function* () {
      const inserted = yield* run(
        client<GrantRow>`
          INSERT INTO ${client(GRANTS)}
            (id, idempotency_key, subject, plan_id, entitlements, source, status,
             granted_at, expires_at, revoked_at, metadata)
          VALUES (
            ${`grant:${input.idempotencyKey}`},
            ${input.idempotencyKey},
            ${input.subject},
            ${optional(input.planId)},
            ${encodeEntitlements(input.entitlements)},
            ${input.source},
            ${"active"},
            ${input.grantedAt},
            ${optional(input.expiresAt)},
            ${null},
            ${encodeMetadata(input.metadata)}
          )
          ON CONFLICT (idempotency_key) DO UPDATE SET
            plan_id = excluded.plan_id,
            entitlements = excluded.entitlements,
            source = excluded.source,
            status = 'active',
            granted_at = excluded.granted_at,
            expires_at = excluded.expires_at,
            revoked_at = NULL,
            metadata = excluded.metadata
          WHERE ${client(GRANTS)}.subject = excluded.subject
          RETURNING *
        `,
        "grant",
      );
      const first = inserted[0];
      if (first !== undefined) return yield* rowToGrant(first);
      const existing = yield* getGrantRowByKey(input.idempotencyKey);
      if (Option.isNone(existing)) {
        return yield* bareStoreError(
          `Grant ${input.idempotencyKey} conflicted without an existing row`,
        );
      }
      if (existing.value.subject !== input.subject) {
        return yield* grantConflict(input, existing.value);
      }
      return existing.value;
    });

  const startTrial = (input: TrialInput): Effect.Effect<Trial, StoreError | TrialConflict> =>
    Effect.gen(function* () {
      const inserted = yield* run(
        client<TrialRow>`
          INSERT INTO ${client(TRIALS)}
            (id, subject, plan_id, entitlements, started_at, expires_at, ended_at)
          VALUES (
            ${trialIdFor(input.subject, input.planId)},
            ${input.subject},
            ${input.planId},
            ${encodeEntitlements(input.entitlements)},
            ${input.startedAt},
            ${input.expiresAt},
            ${null}
          )
          ON CONFLICT (id) DO NOTHING
          RETURNING *
        `,
        "start trial",
      );
      const first = inserted[0];
      if (first !== undefined) return yield* rowToTrial(first);
      const existing = yield* run(
        client<TrialRow>`SELECT * FROM ${client(TRIALS)} WHERE id = ${trialIdFor(input.subject, input.planId)}`,
        "get trial",
      );
      const trial = existing[0];
      if (trial === undefined) {
        return yield* bareStoreError(
          `Trial ${trialIdFor(input.subject, input.planId)} conflicted without a row`,
        );
      }
      const decoded = yield* rowToTrial(trial);
      if (decoded.subject !== input.subject || decoded.planId !== input.planId) {
        return yield* trialConflict(input, decoded);
      }
      return decoded;
    });

  const endTrial = (
    input: EndTrialInput,
  ): Effect.Effect<Option.Option<Trial>, StoreError | TrialConflict> =>
    Effect.gen(function* () {
      const id = trialIdFor(input.subject, input.planId);
      const updated = yield* run(
        client<TrialRow>`
          UPDATE ${client(TRIALS)}
          SET ended_at = ${input.endedAt}
          WHERE id = ${id} AND ended_at IS NULL
          RETURNING *
        `,
        "end trial",
      );
      const first = updated[0];
      if (first !== undefined) return Option.some(yield* rowToTrial(first));
      const existing = yield* run(
        client<TrialRow>`SELECT * FROM ${client(TRIALS)} WHERE id = ${id}`,
        "get trial",
      );
      const row = existing[0];
      if (row === undefined) return Option.none<Trial>();
      const decoded = yield* rowToTrial(row);
      if (decoded.subject !== input.subject || decoded.planId !== input.planId) {
        return yield* trialConflict(
          {
            subject: input.subject,
            planId: input.planId,
            entitlements: decoded.entitlements,
            startedAt: decoded.startedAt,
            expiresAt: decoded.expiresAt,
          },
          decoded,
        );
      }
      return Option.some(decoded);
    });

  const grantsFor = (subject: string): Effect.Effect<ReadonlyArray<Grant>, StoreError> =>
    run(
      client<GrantRow>`SELECT * FROM ${client(GRANTS)} WHERE subject = ${subject}`,
      "list grants",
    ).pipe(
      Effect.flatMap((rows) => Effect.forEach(rows, (row) => rowToGrant(row), { concurrency: 1 })),
    );

  const trialsFor = (subject: string): Effect.Effect<ReadonlyArray<Trial>, StoreError> =>
    run(
      client<TrialRow>`SELECT * FROM ${client(TRIALS)} WHERE subject = ${subject}`,
      "list trials",
    ).pipe(
      Effect.flatMap((rows) => Effect.forEach(rows, (row) => rowToTrial(row), { concurrency: 1 })),
    );

  return {
    putPlan: (plan) =>
      run(
        client`
          INSERT INTO ${client(PLANS)} (id, data) VALUES (${plan.id}, ${encodePlan(plan)})
          ON CONFLICT (id) DO UPDATE SET data = excluded.data
        `,
        "put plan",
      ).pipe(Effect.asVoid),
    getPlan: (id) =>
      run(client<PlanRow>`SELECT * FROM ${client(PLANS)} WHERE id = ${id}`, "get plan").pipe(
        Effect.flatMap((rows) =>
          rows[0] === undefined ? Effect.succeedNone : decodePlan(rows[0]).pipe(Effect.asSome),
        ),
      ),
    listPlans: run(client<PlanRow>`SELECT * FROM ${client(PLANS)}`, "list plans").pipe(
      Effect.flatMap((rows) => Effect.forEach(rows, (row) => decodePlan(row), { concurrency: 1 })),
    ),

    putSku: (sku) =>
      run(
        client`
          INSERT INTO ${client(SKUS)} (id, data) VALUES (${sku.id}, ${encodeSku(sku)})
          ON CONFLICT (id) DO UPDATE SET data = excluded.data
        `,
        "put SKU",
      ).pipe(Effect.asVoid),
    getSku: (id) =>
      run(client<PlanRow>`SELECT * FROM ${client(SKUS)} WHERE id = ${id}`, "get SKU").pipe(
        Effect.flatMap((rows) =>
          rows[0] === undefined ? Effect.succeedNone : decodeSku(rows[0]).pipe(Effect.asSome),
        ),
      ),
    listSkus: run(client<PlanRow>`SELECT * FROM ${client(SKUS)}`, "list SKUs").pipe(
      Effect.flatMap((rows) => Effect.forEach(rows, (row) => decodeSku(row), { concurrency: 1 })),
    ),

    grant,
    getGrant: getGrantRow,
    grantsFor,
    revoke: (input: RevokeGrantInput) => revokeById(input.subject, input.grantId, input.revokedAt),
    revokeByKey: (input: RevokeGrantByKeyInput) =>
      getGrantRowByKey(input.idempotencyKey).pipe(
        Effect.flatMap((found) =>
          Option.isNone(found)
            ? Effect.succeedNone
            : revokeById(input.subject, found.value.id, input.revokedAt),
        ),
      ),

    startTrial,
    endTrial,
    trialFor: (subject, planId) =>
      run(
        client<TrialRow>`SELECT * FROM ${client(TRIALS)} WHERE id = ${trialIdFor(subject, planId)}`,
        "get trial",
      ).pipe(
        Effect.flatMap((rows) =>
          rows[0] === undefined ? Effect.succeedNone : rowToTrial(rows[0]).pipe(Effect.asSome),
        ),
      ),
    trialsFor,

    entitlementsFor: (subject, now) =>
      Effect.gen(function* () {
        const grants = yield* grantsFor(subject);
        const trials = yield* trialsFor(subject);
        return resolveEntitlements(subject, grants, trials, now);
      }),
    hasEntitlement: (subject, feature, now) =>
      Effect.gen(function* () {
        const grants = yield* grantsFor(subject);
        const trials = yield* trialsFor(subject);
        return resolveEntitlements(subject, grants, trials, now).some(
          (entitlement) => entitlement.feature === feature,
        );
      }),

    recordEvent: (eventId, now) =>
      run(
        client<{ readonly id: string }>`
          INSERT INTO ${client(EVENTS)} (id, recorded_at) VALUES (${eventId}, ${now})
          ON CONFLICT (id) DO NOTHING
          RETURNING id
        `,
        "record event",
      ).pipe(Effect.map((rows) => rows.length > 0)),

    sweepExpired: (now) =>
      Effect.gen(function* () {
        const grants = yield* run(
          client<{ readonly id: string }>`
            UPDATE ${client(GRANTS)}
            SET status = 'expired'
            WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= ${now}
            RETURNING id
          `,
          "sweep grants",
        );
        const trials = yield* run(
          client<{ readonly id: string }>`
            UPDATE ${client(TRIALS)}
            SET ended_at = expires_at
            WHERE ended_at IS NULL AND expires_at <= ${now}
            RETURNING id
          `,
          "sweep trials",
        );
        const result: SweepResult = { grants: grants.length, trials: trials.length };
        return result;
      }),
  };
};

/** SQL store constructors for any Effect SQL client. */
export const SqlStore = {
  make: sqlEntitlementStore,
  migrate: migrateSqlEntitlementStore,
  layer: (
    options: { readonly migrate?: boolean } = {},
  ): Layer.Layer<EntitlementStore, StoreError, SqlClient.SqlClient> =>
    Layer.effect(
      EntitlementStore,
      Effect.gen(function* () {
        const client = yield* SqlClient.SqlClient;
        if (options.migrate !== false) yield* migrateSqlEntitlementStore(client);
        return sqlEntitlementStore(client);
      }),
    ),
} as const;
