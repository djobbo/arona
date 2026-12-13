import { Effect, Layer, Schema } from "effect";
import { SqlClient, SqlError } from "effect/sql";
import {
  emptyUsageTotals,
  newAppId,
  newDeploymentId,
  newDomainId,
  newEnvironmentId,
  newProjectId,
  newSecretRefId,
  newUsageRecordId,
  nowMillis,
  currentUsagePeriod,
  AppId,
  DeploymentId,
  DeploymentManifest,
  DeploymentStatus,
  DomainId,
  DomainStatus,
  EnvironmentId,
  Hostname,
  PlanId,
  ProjectId,
  SecretProvider,
  Slug,
  SecretRefId,
  UsagePeriod,
  UsageRecordId,
  type App,
  type CreateAppInput,
  type CreateDomainInput,
  type CreateEnvironmentInput,
  type CreateProjectInput,
  type CreateSecretRefInput,
  type DeployInput,
  type Deployment,
  type Domain,
  type Environment,
  type PlanId as PlanIdType,
  type Project,
  type ProjectId as ProjectIdType,
  type RecordUsageInput,
  type RollbackInput,
  type SecretRef,
  type UsageMetric,
  type UsageRecord,
  type UsageTotals,
} from "./domain";
import { cloudConflict, cloudNotFound, cloudStoreError } from "./errors";
import {
  CloudStore,
  DEFAULT_DEPLOYMENT_LIMIT,
  DEFAULT_USAGE_RECORD_LIMIT,
  MAX_DEPLOYMENT_LIMIT,
  MAX_USAGE_RECORD_LIMIT,
  type ListDeploymentsInput,
  type StoreError,
  type UsageRecordsQuery,
  type UsageTotalsQuery,
} from "./store";

/*
 * The SQL store talks to `effect/sql`'s `SqlClient`, not a driver. It uses
 * portable DDL, parameters and `ON CONFLICT` upserts (SQLite and PostgreSQL),
 * so a host can supply `@effect/sql-sqlite-node`, `@effect/sql-d1`, or a
 * Postgres client without this package depending on any of them.
 */

const TABLES = {
  projects: "arona_cloud_projects",
  apps: "arona_cloud_apps",
  environments: "arona_cloud_environments",
  deployments: "arona_cloud_deployments",
  domains: "arona_cloud_domains",
  secrets: "arona_cloud_secret_refs",
  usage: "arona_cloud_usage_totals",
  usageRecords: "arona_cloud_usage_records",
} as const;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS ${TABLES.projects} (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    plan TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ${TABLES.apps} (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    name TEXT NOT NULL,
    slug TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (project_id, slug)
  )`,
  `CREATE TABLE IF NOT EXISTS ${TABLES.environments} (
    id TEXT PRIMARY KEY,
    app_id TEXT NOT NULL,
    name TEXT NOT NULL,
    current_deployment_id TEXT,
    created_at INTEGER NOT NULL,
    UNIQUE (app_id, name)
  )`,
  `CREATE TABLE IF NOT EXISTS ${TABLES.deployments} (
    id TEXT PRIMARY KEY,
    app_id TEXT NOT NULL,
    environment_id TEXT NOT NULL,
    version TEXT NOT NULL,
    manifest TEXT NOT NULL,
    status TEXT NOT NULL,
    previous_deployment_id TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS ${TABLES.deployments}_environment
    ON ${TABLES.deployments} (environment_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS ${TABLES.domains} (
    id TEXT PRIMARY KEY,
    environment_id TEXT NOT NULL,
    hostname TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (environment_id, hostname)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS ${TABLES.domains}_hostname
    ON ${TABLES.domains} (hostname)`,
  `CREATE TABLE IF NOT EXISTS ${TABLES.secrets} (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    environment_id TEXT,
    name TEXT NOT NULL,
    provider TEXT NOT NULL,
    locator TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (project_id, name)
  )`,
  `CREATE TABLE IF NOT EXISTS ${TABLES.usage} (
    app_id TEXT NOT NULL,
    environment_id TEXT NOT NULL,
    period TEXT NOT NULL,
    monthly_active_sessions INTEGER NOT NULL DEFAULT 0,
    interactions INTEGER NOT NULL DEFAULT 0,
    traces INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (app_id, environment_id, period)
  )`,
  `CREATE TABLE IF NOT EXISTS ${TABLES.usageRecords} (
    id TEXT PRIMARY KEY,
    app_id TEXT NOT NULL,
    environment_id TEXT,
    metric TEXT NOT NULL,
    quantity INTEGER NOT NULL,
    period TEXT NOT NULL,
    recorded_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS ${TABLES.usageRecords}_app_period
    ON ${TABLES.usageRecords} (app_id, period, recorded_at)`,
  `CREATE INDEX IF NOT EXISTS ${TABLES.usageRecords}_environment_period
    ON ${TABLES.usageRecords} (app_id, period, environment_id, recorded_at)`,
];

export const migrate = (client: SqlClient.SqlClient): Effect.Effect<void, StoreError> =>
  Effect.gen(function* () {
    for (const statement of SCHEMA) {
      yield* client.unsafe(statement);
    }
  }).pipe(Effect.mapError((cause) => cloudStoreError("Cloud schema migration failed", cause)));

const ProjectRow = Schema.Struct({
  id: ProjectId,
  name: Schema.NonEmptyString,
  slug: Slug,
  plan: PlanId,
  created_at: Schema.Finite,
  updated_at: Schema.Finite,
});
type ProjectRow = typeof ProjectRow.Type;

const AppRow = Schema.Struct({
  id: AppId,
  project_id: ProjectId,
  name: Schema.NonEmptyString,
  slug: Slug,
  created_at: Schema.Finite,
});
type AppRow = typeof AppRow.Type;

const EnvironmentRow = Schema.Struct({
  id: EnvironmentId,
  app_id: AppId,
  name: Schema.NonEmptyString,
  current_deployment_id: Schema.NullOr(DeploymentId),
  created_at: Schema.Finite,
});
type EnvironmentRow = typeof EnvironmentRow.Type;

const DeploymentRow = Schema.Struct({
  id: DeploymentId,
  app_id: AppId,
  environment_id: EnvironmentId,
  version: Schema.NonEmptyString,
  manifest: Schema.String,
  status: DeploymentStatus,
  previous_deployment_id: Schema.NullOr(DeploymentId),
  created_at: Schema.Finite,
});
type DeploymentRow = typeof DeploymentRow.Type;

const DomainRow = Schema.Struct({
  id: DomainId,
  environment_id: EnvironmentId,
  hostname: Hostname,
  status: DomainStatus,
  created_at: Schema.Finite,
});
type DomainRow = typeof DomainRow.Type;

const SecretRow = Schema.Struct({
  id: SecretRefId,
  project_id: ProjectId,
  environment_id: Schema.NullOr(EnvironmentId),
  name: Schema.NonEmptyString,
  provider: SecretProvider,
  locator: Schema.NonEmptyString,
  created_at: Schema.Finite,
});
type SecretRow = typeof SecretRow.Type;

const UsageRow = Schema.Struct({
  app_id: AppId,
  environment_id: Schema.String,
  period: UsagePeriod,
  monthly_active_sessions: Schema.Int,
  interactions: Schema.Int,
  traces: Schema.Int,
  updated_at: Schema.Finite,
});
type UsageRow = typeof UsageRow.Type;

const UsageRecordRow = Schema.Struct({
  id: UsageRecordId,
  app_id: AppId,
  environment_id: Schema.NullOr(EnvironmentId),
  metric: Schema.Literals(["monthlyActiveSessions", "interactions", "traces"]),
  quantity: Schema.Int,
  period: UsagePeriod,
  recorded_at: Schema.Finite,
});
type UsageRecordRow = typeof UsageRecordRow.Type;

const decode = <A>(
  schema: Schema.Codec<A, unknown, never, never>,
  row: unknown,
  label: string,
): Effect.Effect<A, StoreError> =>
  Schema.decodeUnknownEffect(schema)(row).pipe(
    Effect.mapError((cause) => cloudStoreError(`${label} row failed to decode`, cause)),
  );

const guard = <A>(
  effect: Effect.Effect<A, SqlError.SqlError | StoreError>,
  label: string,
): Effect.Effect<A, StoreError> =>
  effect.pipe(
    Effect.catchIf(
      (cause): cause is SqlError.SqlError => cause instanceof SqlError.SqlError,
      (cause) => Effect.fail(cloudStoreError(`${label} failed`, cause)),
    ),
  );

const projectFrom = (row: ProjectRow): Project => ({
  id: row.id,
  name: row.name,
  slug: row.slug,
  plan: row.plan,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const appFrom = (row: AppRow): App => ({
  id: row.id,
  projectId: row.project_id,
  name: row.name,
  slug: row.slug,
  createdAt: row.created_at,
});

const environmentFrom = (row: EnvironmentRow): Environment => ({
  id: row.id,
  appId: row.app_id,
  name: row.name,
  createdAt: row.created_at,
  ...(row.current_deployment_id === null ? {} : { currentDeploymentId: row.current_deployment_id }),
});

const deploymentFrom = (row: DeploymentRow): Effect.Effect<Deployment, StoreError> =>
  Effect.gen(function* () {
    const manifest = yield* decode(
      Schema.fromJsonString(DeploymentManifest),
      row.manifest,
      "deployment manifest",
    );
    return {
      id: row.id,
      appId: row.app_id,
      environmentId: row.environment_id,
      version: row.version,
      manifest,
      status: row.status,
      createdAt: row.created_at,
      ...(row.previous_deployment_id === null
        ? {}
        : { previousDeploymentId: row.previous_deployment_id }),
    };
  });

const domainFrom = (row: DomainRow): Domain => ({
  id: row.id,
  environmentId: row.environment_id,
  hostname: row.hostname,
  status: row.status,
  createdAt: row.created_at,
});

const secretFrom = (row: SecretRow): SecretRef => ({
  id: row.id,
  projectId: row.project_id,
  name: row.name,
  provider: row.provider,
  locator: row.locator,
  createdAt: row.created_at,
  ...(row.environment_id === null ? {} : { environmentId: row.environment_id }),
});

const usageRecordFrom = (row: UsageRecordRow): UsageRecord => ({
  id: row.id,
  appId: row.app_id,
  metric: row.metric,
  quantity: row.quantity,
  period: row.period,
  recordedAt: row.recorded_at,
  ...(row.environment_id === null ? {} : { environmentId: row.environment_id }),
});

const totalsFrom = (row: UsageRow): UsageTotals => ({
  appId: row.app_id,
  period: row.period,
  monthlyActiveSessions: row.monthly_active_sessions,
  interactions: row.interactions,
  traces: row.traces,
  updatedAt: row.updated_at,
  ...(row.environment_id === "" ? {} : { environmentId: EnvironmentId.make(row.environment_id) }),
});

const usageRecordLimit = (limit: number | undefined): number => {
  if (limit === undefined) return DEFAULT_USAGE_RECORD_LIMIT;
  if (!Number.isFinite(limit)) return DEFAULT_USAGE_RECORD_LIMIT;
  return Math.min(MAX_USAGE_RECORD_LIMIT, Math.max(1, Math.trunc(limit)));
};

const deploymentLimit = (limit: number | undefined): number => {
  if (limit === undefined) return DEFAULT_DEPLOYMENT_LIMIT;
  if (!Number.isFinite(limit)) return DEFAULT_DEPLOYMENT_LIMIT;
  return Math.min(MAX_DEPLOYMENT_LIMIT, Math.max(1, Math.trunc(limit)));
};

/** A column identifier for a usage metric, never a SQL parameter. */
const metricColumn = (metric: UsageMetric) => {
  switch (metric) {
    case "monthlyActiveSessions":
      return "monthly_active_sessions";
    case "interactions":
      return "interactions";
    case "traces":
      return "traces";
  }
};

const sqlStore = (sql: SqlClient.SqlClient): Effect.Effect<CloudStore["Service"]> =>
  Effect.gen(function* () {
    yield* Effect.void;
    const createProject = Effect.fnUntraced(function* (
      input: CreateProjectInput,
    ): Effect.fn.Return<Project, StoreError> {
      const now = nowMillis();
      const project: Project = {
        id: newProjectId(),
        name: input.name,
        slug: input.slug,
        plan: input.plan ?? "free",
        createdAt: now,
        updatedAt: now,
      };
      yield* guard(
        sql.withTransaction(
          Effect.gen(function* () {
            const existing = yield* sql<{ readonly id: string }>`
              SELECT id FROM ${sql(TABLES.projects)} WHERE slug = ${input.slug} LIMIT 1
            `;
            if (existing.length > 0) {
              return yield* cloudConflict(
                "project",
                "slug",
                input.slug,
                `Project slug ${input.slug} is already in use`,
              );
            }
            yield* sql`
              INSERT INTO ${sql(TABLES.projects)} (id, name, slug, plan, created_at, updated_at)
              VALUES (${project.id}, ${project.name}, ${project.slug}, ${project.plan}, ${project.createdAt}, ${project.updatedAt})
            `;
          }),
        ),
        "create project",
      );
      return project;
    });

    const getProject = Effect.fnUntraced(function* (
      id: ProjectIdType,
    ): Effect.fn.Return<Project, StoreError> {
      const rows = yield* guard(
        sql<ProjectRow>`
          SELECT id, name, slug, plan, created_at, updated_at
          FROM ${sql(TABLES.projects)} WHERE id = ${id} LIMIT 1
        `,
        "read project",
      );
      const row = rows[0];
      if (row === undefined) return yield* cloudNotFound("project", id);
      return projectFrom(yield* decode(ProjectRow, row, "project"));
    });

    const updatePlan = Effect.fnUntraced(function* (
      projectId: ProjectIdType,
      plan: PlanIdType,
    ): Effect.fn.Return<Project, StoreError> {
      const now = nowMillis();
      yield* guard(
        sql`
          UPDATE ${sql(TABLES.projects)} SET plan = ${plan}, updated_at = ${now}
          WHERE id = ${projectId}
        `,
        "update project plan",
      );
      const rows = yield* guard(
        sql<ProjectRow>`
          SELECT id, name, slug, plan, created_at, updated_at
          FROM ${sql(TABLES.projects)} WHERE id = ${projectId} LIMIT 1
        `,
        "read project",
      );
      const row = rows[0];
      if (row === undefined) return yield* cloudNotFound("project", projectId);
      return projectFrom(yield* decode(ProjectRow, row, "project"));
    });

    const createApp = Effect.fnUntraced(function* (
      input: CreateAppInput,
    ): Effect.fn.Return<App, StoreError> {
      const now = nowMillis();
      const app: App = {
        id: newAppId(),
        projectId: input.projectId,
        name: input.name,
        slug: input.slug,
        createdAt: now,
      };
      yield* guard(
        sql.withTransaction(
          Effect.gen(function* () {
            const project = yield* sql<{ readonly id: string }>`
              SELECT id FROM ${sql(TABLES.projects)} WHERE id = ${input.projectId} LIMIT 1
            `;
            if (project.length === 0) {
              return yield* cloudNotFound("project", input.projectId);
            }
            const existing = yield* sql<{ readonly id: string }>`
              SELECT id FROM ${sql(TABLES.apps)}
              WHERE project_id = ${input.projectId} AND slug = ${input.slug} LIMIT 1
            `;
            if (existing.length > 0) {
              return yield* cloudConflict(
                "app",
                "slug",
                input.slug,
                `App slug ${input.slug} is already in use in this project`,
              );
            }
            yield* sql`
              INSERT INTO ${sql(TABLES.apps)} (id, project_id, name, slug, created_at)
              VALUES (${app.id}, ${app.projectId}, ${app.name}, ${app.slug}, ${app.createdAt})
            `;
          }),
        ),
        "create app",
      );
      return app;
    });

    const getApp = Effect.fnUntraced(function* (id: AppId): Effect.fn.Return<App, StoreError> {
      const rows = yield* guard(
        sql<AppRow>`
          SELECT id, project_id, name, slug, created_at
          FROM ${sql(TABLES.apps)} WHERE id = ${id} LIMIT 1
        `,
        "read app",
      );
      const row = rows[0];
      if (row === undefined) return yield* cloudNotFound("app", id);
      return appFrom(yield* decode(AppRow, row, "app"));
    });

    const listApps = Effect.fnUntraced(function* (
      projectId: ProjectIdType,
    ): Effect.fn.Return<ReadonlyArray<App>, StoreError> {
      const rows = yield* guard(
        sql<AppRow>`
          SELECT id, project_id, name, slug, created_at
          FROM ${sql(TABLES.apps)} WHERE project_id = ${projectId}
          ORDER BY created_at ASC, id ASC
        `,
        "list apps",
      );
      return yield* Effect.forEach(rows, (row) =>
        decode(AppRow, row, "app").pipe(Effect.map(appFrom)),
      );
    });

    const createEnvironment = Effect.fnUntraced(function* (
      input: CreateEnvironmentInput,
    ): Effect.fn.Return<Environment, StoreError> {
      const now = nowMillis();
      const environment: Environment = {
        id: newEnvironmentId(),
        appId: input.appId,
        name: input.name,
        createdAt: now,
      };
      yield* guard(
        sql.withTransaction(
          Effect.gen(function* () {
            const app = yield* sql<{ readonly id: string }>`
              SELECT id FROM ${sql(TABLES.apps)} WHERE id = ${input.appId} LIMIT 1
            `;
            if (app.length === 0) {
              return yield* cloudNotFound("app", input.appId);
            }
            const existing = yield* sql<{ readonly id: string }>`
              SELECT id FROM ${sql(TABLES.environments)}
              WHERE app_id = ${input.appId} AND name = ${input.name} LIMIT 1
            `;
            if (existing.length > 0) {
              return yield* cloudConflict(
                "environment",
                "name",
                input.name,
                `Environment ${input.name} already exists for this app`,
              );
            }
            yield* sql`
              INSERT INTO ${sql(TABLES.environments)} (id, app_id, name, current_deployment_id, created_at)
              VALUES (${environment.id}, ${environment.appId}, ${environment.name}, ${null}, ${environment.createdAt})
            `;
          }),
        ),
        "create environment",
      );
      return environment;
    });

    const getEnvironment = Effect.fnUntraced(function* (
      id: EnvironmentId,
    ): Effect.fn.Return<Environment, StoreError> {
      const rows = yield* guard(
        sql<EnvironmentRow>`
          SELECT id, app_id, name, current_deployment_id, created_at
          FROM ${sql(TABLES.environments)} WHERE id = ${id} LIMIT 1
        `,
        "read environment",
      );
      const row = rows[0];
      if (row === undefined) return yield* cloudNotFound("environment", id);
      return environmentFrom(yield* decode(EnvironmentRow, row, "environment"));
    });

    const listEnvironments = Effect.fnUntraced(function* (
      appId: AppId,
    ): Effect.fn.Return<ReadonlyArray<Environment>, StoreError> {
      const rows = yield* guard(
        sql<EnvironmentRow>`
          SELECT id, app_id, name, current_deployment_id, created_at
          FROM ${sql(TABLES.environments)} WHERE app_id = ${appId}
          ORDER BY created_at ASC, id ASC
        `,
        "list environments",
      );
      return yield* Effect.forEach(rows, (row) =>
        decode(EnvironmentRow, row, "environment").pipe(Effect.map(environmentFrom)),
      );
    });

    const deploy = Effect.fnUntraced(function* (
      input: DeployInput,
    ): Effect.fn.Return<Deployment, StoreError> {
      const now = nowMillis();
      return yield* guard(
        sql.withTransaction(
          Effect.gen(function* () {
            const environments = yield* sql<EnvironmentRow>`
              SELECT id, app_id, name, current_deployment_id, created_at
              FROM ${sql(TABLES.environments)} WHERE id = ${input.environmentId} LIMIT 1
            `;
            const environmentRow = environments[0];
            if (environmentRow === undefined) {
              return yield* cloudNotFound("environment", input.environmentId);
            }
            const environment = environmentFrom(
              yield* decode(EnvironmentRow, environmentRow, "environment"),
            );
            const previousId = environment.currentDeploymentId;
            // Two deploys can land in the same millisecond. Keep the history
            // cursor strictly monotonic per environment so listDeployments is
            // deterministic and matches the in-memory store.
            const latest = yield* sql<{ readonly created_at: number }>`
              SELECT created_at FROM ${sql(TABLES.deployments)}
              WHERE environment_id = ${environment.id}
              ORDER BY created_at DESC, id DESC LIMIT 1
            `;
            const createdAt = Math.max(now, (latest[0]?.created_at ?? 0) + 1);
            const deployment: Deployment = {
              id: newDeploymentId(),
              appId: environment.appId,
              environmentId: environment.id,
              version: input.version,
              manifest: input.manifest,
              status: "active",
              createdAt,
              ...(previousId === undefined ? {} : { previousDeploymentId: previousId }),
            };
            if (previousId !== undefined) {
              yield* sql`
                UPDATE ${sql(TABLES.deployments)} SET status = 'superseded'
                WHERE id = ${previousId} AND status = 'active'
              `;
            }
            yield* sql`
              INSERT INTO ${sql(TABLES.deployments)}
                (id, app_id, environment_id, version, manifest, status, previous_deployment_id, created_at)
              VALUES (
                ${deployment.id}, ${deployment.appId}, ${deployment.environmentId},
                ${deployment.version}, ${JSON.stringify(deployment.manifest)},
                ${deployment.status}, ${previousId ?? null}, ${deployment.createdAt}
              )
            `;
            yield* sql`
              UPDATE ${sql(TABLES.environments)} SET current_deployment_id = ${deployment.id}
              WHERE id = ${environment.id}
            `;
            return deployment;
          }),
        ),
        "deploy manifest",
      );
    });

    const rollback = Effect.fnUntraced(function* (
      input: RollbackInput,
    ): Effect.fn.Return<Deployment, StoreError> {
      return yield* guard(
        sql.withTransaction(
          Effect.gen(function* () {
            const environments = yield* sql<EnvironmentRow>`
              SELECT id, app_id, name, current_deployment_id, created_at
              FROM ${sql(TABLES.environments)} WHERE id = ${input.environmentId} LIMIT 1
            `;
            const environmentRow = environments[0];
            if (environmentRow === undefined) {
              return yield* cloudNotFound("environment", input.environmentId);
            }
            const environment = environmentFrom(
              yield* decode(EnvironmentRow, environmentRow, "environment"),
            );
            const currentId = environment.currentDeploymentId;
            if (currentId === undefined) {
              return yield* cloudConflict(
                "deployment",
                "current",
                input.environmentId,
                "Environment has no active deployment to roll back",
              );
            }
            const currentRows = yield* sql<DeploymentRow>`
              SELECT id, app_id, environment_id, version, manifest, status,
                previous_deployment_id, created_at
              FROM ${sql(TABLES.deployments)} WHERE id = ${currentId} LIMIT 1
            `;
            const currentRow = currentRows[0];
            if (currentRow === undefined) {
              return yield* cloudNotFound("deployment", currentId);
            }
            const current = yield* deploymentFrom(
              yield* decode(DeploymentRow, currentRow, "deployment"),
            );
            const targetId = input.deploymentId ?? current.previousDeploymentId;
            if (targetId === undefined) {
              return yield* cloudConflict(
                "deployment",
                "previous",
                currentId,
                "No previous deployment is available for rollback",
              );
            }
            const targetRows = yield* sql<DeploymentRow>`
              SELECT id, app_id, environment_id, version, manifest, status,
                previous_deployment_id, created_at
              FROM ${sql(TABLES.deployments)} WHERE id = ${targetId} LIMIT 1
            `;
            const targetRow = targetRows[0];
            if (targetRow === undefined) {
              return yield* cloudNotFound("deployment", targetId);
            }
            const target = yield* deploymentFrom(
              yield* decode(DeploymentRow, targetRow, "deployment"),
            );
            if (target.environmentId !== input.environmentId) {
              return yield* cloudConflict(
                "deployment",
                "environmentId",
                targetId,
                "A deployment can only be rolled back inside its own environment",
              );
            }
            if (target.id === currentId) {
              return yield* cloudConflict(
                "deployment",
                "deploymentId",
                targetId,
                "Deployment is already active",
              );
            }
            yield* sql`
              UPDATE ${sql(TABLES.deployments)} SET status = 'rolledBack'
              WHERE id = ${currentId}
            `;
            yield* sql`
              UPDATE ${sql(TABLES.deployments)} SET status = 'active'
              WHERE id = ${targetId}
            `;
            yield* sql`
              UPDATE ${sql(TABLES.environments)} SET current_deployment_id = ${targetId}
              WHERE id = ${input.environmentId}
            `;
            return { ...target, status: "active" } satisfies Deployment;
          }),
        ),
        "rollback deployment",
      );
    });

    const getDeployment = Effect.fnUntraced(function* (
      id: DeploymentId,
    ): Effect.fn.Return<Deployment, StoreError> {
      const rows = yield* guard(
        sql<DeploymentRow>`
          SELECT id, app_id, environment_id, version, manifest, status,
            previous_deployment_id, created_at
          FROM ${sql(TABLES.deployments)} WHERE id = ${id} LIMIT 1
        `,
        "read deployment",
      );
      const row = rows[0];
      if (row === undefined) return yield* cloudNotFound("deployment", id);
      return yield* deploymentFrom(yield* decode(DeploymentRow, row, "deployment"));
    });

    const listDeployments = Effect.fnUntraced(function* (
      input: ListDeploymentsInput,
    ): Effect.fn.Return<ReadonlyArray<Deployment>, StoreError> {
      const rows = yield* guard(
        sql<DeploymentRow>`
          SELECT id, app_id, environment_id, version, manifest, status,
            previous_deployment_id, created_at
          FROM ${sql(TABLES.deployments)} WHERE environment_id = ${input.environmentId}
          ORDER BY created_at DESC, id DESC LIMIT ${deploymentLimit(input.limit)}
        `,
        "list deployments",
      );
      return yield* Effect.forEach(rows, (row) =>
        decode(DeploymentRow, row, "deployment").pipe(Effect.flatMap(deploymentFrom)),
      );
    });

    const addDomain = Effect.fnUntraced(function* (
      input: CreateDomainInput,
    ): Effect.fn.Return<Domain, StoreError> {
      const now = nowMillis();
      const domain: Domain = {
        id: newDomainId(),
        environmentId: input.environmentId,
        hostname: input.hostname,
        status: "pending",
        createdAt: now,
      };
      yield* guard(
        sql.withTransaction(
          Effect.gen(function* () {
            const environment = yield* sql<{ readonly id: string }>`
              SELECT id FROM ${sql(TABLES.environments)} WHERE id = ${input.environmentId} LIMIT 1
            `;
            if (environment.length === 0) {
              return yield* cloudNotFound("environment", input.environmentId);
            }
            const existing = yield* sql<{ readonly id: string }>`
              SELECT id FROM ${sql(TABLES.domains)}
              WHERE hostname = ${input.hostname}
              LIMIT 1
            `;
            if (existing.length > 0) {
              return yield* cloudConflict(
                "domain",
                "hostname",
                input.hostname,
                `Hostname ${input.hostname} is already attached to an environment`,
              );
            }
            yield* sql`
              INSERT INTO ${sql(TABLES.domains)} (id, environment_id, hostname, status, created_at)
              VALUES (${domain.id}, ${domain.environmentId}, ${domain.hostname}, ${domain.status}, ${domain.createdAt})
            `;
          }),
        ),
        "add domain",
      );
      return domain;
    });

    const listDomains = Effect.fnUntraced(function* (
      environmentId: EnvironmentId,
    ): Effect.fn.Return<ReadonlyArray<Domain>, StoreError> {
      const rows = yield* guard(
        sql<DomainRow>`
          SELECT id, environment_id, hostname, status, created_at
          FROM ${sql(TABLES.domains)} WHERE environment_id = ${environmentId}
          ORDER BY created_at ASC, id ASC
        `,
        "list domains",
      );
      return yield* Effect.forEach(rows, (row) =>
        decode(DomainRow, row, "domain").pipe(Effect.map(domainFrom)),
      );
    });

    const addSecretRef = Effect.fnUntraced(function* (
      input: CreateSecretRefInput,
    ): Effect.fn.Return<SecretRef, StoreError> {
      const now = nowMillis();
      const secret: SecretRef = {
        id: newSecretRefId(),
        projectId: input.projectId,
        name: input.name,
        provider: input.provider,
        locator: input.locator,
        createdAt: now,
        ...(input.environmentId === undefined ? {} : { environmentId: input.environmentId }),
      };
      yield* guard(
        sql.withTransaction(
          Effect.gen(function* () {
            const project = yield* sql<{ readonly id: string }>`
              SELECT id FROM ${sql(TABLES.projects)} WHERE id = ${input.projectId} LIMIT 1
            `;
            if (project.length === 0) {
              return yield* cloudNotFound("project", input.projectId);
            }
            if (input.environmentId !== undefined) {
              const environment = yield* sql<{ readonly id: string }>`
                SELECT e.id FROM ${sql(TABLES.environments)} e
                JOIN ${sql(TABLES.apps)} a ON a.id = e.app_id
                WHERE e.id = ${input.environmentId} AND a.project_id = ${input.projectId}
                LIMIT 1
              `;
              if (environment.length === 0) {
                return yield* cloudConflict(
                  "secret",
                  "environmentId",
                  input.environmentId,
                  "Environment does not belong to this project",
                );
              }
            }
            const existing = yield* sql<{ readonly id: string }>`
              SELECT id FROM ${sql(TABLES.secrets)}
              WHERE project_id = ${input.projectId} AND name = ${input.name} LIMIT 1
            `;
            if (existing.length > 0) {
              return yield* cloudConflict(
                "secret",
                "name",
                input.name,
                `Secret ${input.name} already exists in this project`,
              );
            }
            yield* sql`
              INSERT INTO ${sql(TABLES.secrets)}
                (id, project_id, environment_id, name, provider, locator, created_at)
              VALUES (
                ${secret.id}, ${secret.projectId}, ${input.environmentId ?? null},
                ${secret.name}, ${secret.provider}, ${secret.locator}, ${secret.createdAt}
              )
            `;
          }),
        ),
        "add secret reference",
      );
      return secret;
    });

    const listSecretRefs = Effect.fnUntraced(function* (
      projectId: ProjectIdType,
    ): Effect.fn.Return<ReadonlyArray<SecretRef>, StoreError> {
      const rows = yield* guard(
        sql<SecretRow>`
          SELECT id, project_id, environment_id, name, provider, locator, created_at
          FROM ${sql(TABLES.secrets)} WHERE project_id = ${projectId}
          ORDER BY created_at ASC, id ASC
        `,
        "list secret references",
      );
      return yield* Effect.forEach(rows, (row) =>
        decode(SecretRow, row, "secret reference").pipe(Effect.map(secretFrom)),
      );
    });

    const bumpUsage = (
      appId: AppId,
      environmentKey: string,
      period: UsagePeriod,
      metric: UsageMetric,
      quantity: number,
      now: number,
    ) => {
      const column = sql(metricColumn(metric));
      return sql`
        INSERT INTO ${sql(TABLES.usage)}
          (app_id, environment_id, period, ${column}, updated_at)
        VALUES (${appId}, ${environmentKey}, ${period}, ${quantity}, ${now})
        ON CONFLICT (app_id, environment_id, period) DO UPDATE SET
          ${column} = ${sql(TABLES.usage)}.${column} + ${quantity},
          updated_at = ${now}
      `;
    };

    const recordUsage = Effect.fnUntraced(function* (
      input: RecordUsageInput,
    ): Effect.fn.Return<UsageTotals, StoreError> {
      const now = nowMillis();
      const period = input.period ?? currentUsagePeriod();
      return yield* guard(
        sql.withTransaction(
          Effect.gen(function* () {
            const app = yield* sql<{ readonly id: string }>`
              SELECT id FROM ${sql(TABLES.apps)} WHERE id = ${input.appId} LIMIT 1
            `;
            if (app.length === 0) {
              return yield* cloudNotFound("app", input.appId);
            }
            if (input.environmentId !== undefined) {
              const environment = yield* sql<{ readonly id: string }>`
                SELECT id FROM ${sql(TABLES.environments)}
                WHERE id = ${input.environmentId} AND app_id = ${input.appId} LIMIT 1
              `;
              if (environment.length === 0) {
                return yield* cloudConflict(
                  "environment",
                  "appId",
                  input.environmentId,
                  "Environment does not belong to this app",
                );
              }
            }
            yield* bumpUsage(input.appId, "", period, input.metric, input.quantity, now);
            if (input.environmentId !== undefined) {
              yield* bumpUsage(
                input.appId,
                input.environmentId,
                period,
                input.metric,
                input.quantity,
                now,
              );
            }
            yield* sql`
              INSERT INTO ${sql(TABLES.usageRecords)}
                (id, app_id, environment_id, metric, quantity, period, recorded_at)
              VALUES (
                ${newUsageRecordId()}, ${input.appId}, ${input.environmentId ?? null},
                ${input.metric}, ${input.quantity}, ${period}, ${now}
              )
            `;
            const rows = yield* sql<UsageRow>`
              SELECT app_id, environment_id, period, monthly_active_sessions,
                interactions, traces, updated_at
              FROM ${sql(TABLES.usage)}
              WHERE app_id = ${input.appId} AND environment_id = '' AND period = ${period}
              LIMIT 1
            `;
            const row = rows[0];
            if (row === undefined) {
              return yield* cloudStoreError("Usage aggregate disappeared after write");
            }
            return totalsFrom(yield* decode(UsageRow, row, "usage"));
          }),
        ),
        "record usage",
      );
    });

    const usageTotals = Effect.fnUntraced(function* (
      query: UsageTotalsQuery,
    ): Effect.fn.Return<UsageTotals, StoreError> {
      const app = yield* guard(
        sql<{ readonly id: string }>`
          SELECT id FROM ${sql(TABLES.apps)} WHERE id = ${query.appId} LIMIT 1
        `,
        "read app",
      );
      if (app.length === 0) return yield* cloudNotFound("app", query.appId);
      if (query.environmentId !== undefined) {
        const environment = yield* guard(
          sql<{ readonly id: string }>`
            SELECT id FROM ${sql(TABLES.environments)}
            WHERE id = ${query.environmentId} AND app_id = ${query.appId} LIMIT 1
          `,
          "read environment",
        );
        if (environment.length === 0) {
          return yield* cloudConflict(
            "environment",
            "appId",
            query.environmentId,
            "Environment does not belong to this app",
          );
        }
      }
      const environmentKey = query.environmentId ?? "";
      const rows = yield* guard(
        sql<UsageRow>`
          SELECT app_id, environment_id, period, monthly_active_sessions,
            interactions, traces, updated_at
          FROM ${sql(TABLES.usage)}
          WHERE app_id = ${query.appId} AND environment_id = ${environmentKey}
            AND period = ${query.period}
          LIMIT 1
        `,
        "read usage",
      );
      const row = rows[0];
      if (row === undefined) {
        return emptyUsageTotals(query.appId, query.period, query.environmentId);
      }
      return totalsFrom(yield* decode(UsageRow, row, "usage"));
    });

    const listUsageRecords = Effect.fnUntraced(function* (
      query: UsageRecordsQuery,
    ): Effect.fn.Return<ReadonlyArray<UsageRecord>, StoreError> {
      const app = yield* guard(
        sql<{ readonly id: string }>`
          SELECT id FROM ${sql(TABLES.apps)} WHERE id = ${query.appId} LIMIT 1
        `,
        "read app",
      );
      if (app.length === 0) return yield* cloudNotFound("app", query.appId);
      if (query.environmentId !== undefined) {
        const environment = yield* guard(
          sql<{ readonly id: string }>`
            SELECT id FROM ${sql(TABLES.environments)}
            WHERE id = ${query.environmentId} AND app_id = ${query.appId} LIMIT 1
          `,
          "read environment",
        );
        if (environment.length === 0) {
          return yield* cloudConflict(
            "environment",
            "appId",
            query.environmentId,
            "Environment does not belong to this app",
          );
        }
      }
      const rows =
        query.environmentId === undefined
          ? yield* guard(
              sql<UsageRecordRow>`
                SELECT id, app_id, environment_id, metric, quantity, period, recorded_at
                FROM ${sql(TABLES.usageRecords)}
                WHERE app_id = ${query.appId} AND period = ${query.period}
                ORDER BY recorded_at DESC, id DESC LIMIT ${usageRecordLimit(query.limit)}
              `,
              "list usage records",
            )
          : yield* guard(
              sql<UsageRecordRow>`
                SELECT id, app_id, environment_id, metric, quantity, period, recorded_at
                FROM ${sql(TABLES.usageRecords)}
                WHERE app_id = ${query.appId} AND period = ${query.period}
                  AND environment_id = ${query.environmentId}
                ORDER BY recorded_at DESC, id DESC LIMIT ${usageRecordLimit(query.limit)}
              `,
              "list usage records",
            );
      return yield* Effect.forEach(rows, (row) =>
        decode(UsageRecordRow, row, "usage record").pipe(Effect.map(usageRecordFrom)),
      );
    });

    return CloudStore.of({
      createProject,
      getProject,
      updatePlan,
      createApp,
      getApp,
      listApps,
      createEnvironment,
      getEnvironment,
      listEnvironments,
      deploy,
      rollback,
      getDeployment,
      listDeployments,
      addDomain,
      listDomains,
      addSecretRef,
      listSecretRefs,
      recordUsage,
      usageTotals,
      listUsageRecords,
    });
  });

/** Builds the SQL store from an already-open Effect SQL client. */
export const make = sqlStore;

/**
 * An Effect SQL-backed store.
 *
 * The layer requires `SqlClient.SqlClient` and runs the schema migration by
 * default. Swap the client layer for SQLite, D1, or Postgres; nothing in this
 * store imports a driver.
 */
export const layer = (
  options: {
    readonly migrate?: boolean | undefined;
  } = {},
): Layer.Layer<CloudStore, StoreError, SqlClient.SqlClient> =>
  Layer.effect(
    CloudStore,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      if (options.migrate !== false) yield* migrate(sql);
      return yield* sqlStore(sql);
    }),
  );
