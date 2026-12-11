import { DateTime, Schema } from "effect";
import { SecureRandom } from "effect/crypto";

/**
 * Schema-first models for the Arona Cloud control plane.
 *
 * Every model is a plain `Schema.Struct` so the same definition can be used by
 * the in-memory store, an Effect SQL client, the HTTP API, and the OpenAPI
 * export. Identifiers are branded so a project id cannot be passed where an app
 * id is expected.
 */

export const ProjectId = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^prj_[0-9a-z-]+$/)),
  Schema.brand("ProjectId"),
);
export type ProjectId = typeof ProjectId.Type;

export const AppId = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^app_[0-9a-z-]+$/)),
  Schema.brand("AppId"),
);
export type AppId = typeof AppId.Type;

export const EnvironmentId = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^env_[0-9a-z-]+$/)),
  Schema.brand("EnvironmentId"),
);
export type EnvironmentId = typeof EnvironmentId.Type;

export const DeploymentId = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^dep_[0-9a-z-]+$/)),
  Schema.brand("DeploymentId"),
);
export type DeploymentId = typeof DeploymentId.Type;

export const DomainId = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^dom_[0-9a-z-]+$/)),
  Schema.brand("DomainId"),
);
export type DomainId = typeof DomainId.Type;

export const SecretRefId = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^sec_[0-9a-z-]+$/)),
  Schema.brand("SecretRefId"),
);
export type SecretRefId = typeof SecretRefId.Type;

export const UsageRecordId = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^use_[0-9a-z-]+$/)),
  Schema.brand("UsageRecordId"),
);
export type UsageRecordId = typeof UsageRecordId.Type;

const newId = (prefix: string): string => `${prefix}_${SecureRandom.uuidV4Unsafe()}`;

export const newProjectId = (): ProjectId => ProjectId.make(newId("prj"));
export const newAppId = (): AppId => AppId.make(newId("app"));
export const newEnvironmentId = (): EnvironmentId => EnvironmentId.make(newId("env"));
export const newDeploymentId = (): DeploymentId => DeploymentId.make(newId("dep"));
export const newDomainId = (): DomainId => DomainId.make(newId("dom"));
export const newSecretRefId = (): SecretRefId => SecretRefId.make(newId("sec"));
export const newUsageRecordId = (): UsageRecordId => UsageRecordId.make(newId("use"));

/** Lowercase, hyphen-separated names used in URLs and package manifests. */
export const Slug = Schema.NonEmptyString.pipe(
  Schema.check(Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)),
  Schema.brand("Slug"),
);
export type Slug = typeof Slug.Type;

/** A DNS hostname without a scheme or path. */
export const Hostname = Schema.NonEmptyString.pipe(
  Schema.check(
    Schema.isPattern(
      /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/,
    ),
  ),
  Schema.brand("Hostname"),
);
export type Hostname = typeof Hostname.Type;

/** Calendar month in `YYYY-MM` form. Usage and invoices are monthly. */
export const UsagePeriod = Schema.NonEmptyString.pipe(
  Schema.check(Schema.isPattern(/^\d{4}-(?:0[1-9]|1[0-2])$/)),
  Schema.brand("UsagePeriod"),
);
export type UsagePeriod = typeof UsagePeriod.Type;

/** The current UTC month, used when a usage record omits its period. */
export const currentUsagePeriod = (): UsagePeriod => {
  const now = DateTime.toPartsUtc(DateTime.nowUnsafe());
  return UsagePeriod.make(`${now.year}-${String(now.month).padStart(2, "0")}`);
};

export const nowMillis = (): number => DateTime.toEpochMillis(DateTime.nowUnsafe());

export const PlanId = Schema.Literals(["free", "team", "enterprise"]);
export type PlanId = typeof PlanId.Type;

export const Project = Schema.Struct({
  id: ProjectId,
  name: Schema.NonEmptyString,
  slug: Slug,
  plan: PlanId,
  createdAt: Schema.Finite,
  updatedAt: Schema.Finite,
});
export type Project = typeof Project.Type;

export const CreateProjectInput = Schema.Struct({
  name: Schema.NonEmptyString,
  slug: Slug,
  plan: Schema.optional(PlanId),
});
export type CreateProjectInput = typeof CreateProjectInput.Type;

export const App = Schema.Struct({
  id: AppId,
  projectId: ProjectId,
  name: Schema.NonEmptyString,
  slug: Slug,
  createdAt: Schema.Finite,
});
export type App = typeof App.Type;

export const CreateAppInput = Schema.Struct({
  projectId: ProjectId,
  name: Schema.NonEmptyString,
  slug: Slug,
});
export type CreateAppInput = typeof CreateAppInput.Type;

export const Environment = Schema.Struct({
  id: EnvironmentId,
  appId: AppId,
  name: Schema.NonEmptyString,
  currentDeploymentId: Schema.optional(DeploymentId),
  createdAt: Schema.Finite,
});
export type Environment = typeof Environment.Type;

export const CreateEnvironmentInput = Schema.Struct({
  appId: AppId,
  name: Schema.NonEmptyString,
});
export type CreateEnvironmentInput = typeof CreateEnvironmentInput.Type;

export const Runtime = Schema.Literals(["node", "worker"]);
export type Runtime = typeof Runtime.Type;

export const ManifestPlatform = Schema.Literals(["discord", "slack", "both"]);
export type ManifestPlatform = typeof ManifestPlatform.Type;

/**
 * A deployable Arona app manifest.
 *
 * `variables` holds non-secret configuration. `secrets` holds names that must
 * resolve to a {@link SecretRef}; secret material never appears in a manifest,
 * deployment, or API response.
 */
export const DeploymentManifest = Schema.Struct({
  runtime: Runtime,
  entrypoint: Schema.NonEmptyString,
  build: Schema.NonEmptyString,
  platform: ManifestPlatform,
  variables: Schema.Record(Schema.String, Schema.String),
  secrets: Schema.Array(Schema.NonEmptyString),
});
export type DeploymentManifest = typeof DeploymentManifest.Type;

export const DeploymentStatus = Schema.Literals([
  "active",
  "superseded",
  "rolledBack",
]);
export type DeploymentStatus = typeof DeploymentStatus.Type;

export const Deployment = Schema.Struct({
  id: DeploymentId,
  appId: AppId,
  environmentId: EnvironmentId,
  version: Schema.NonEmptyString,
  manifest: DeploymentManifest,
  status: DeploymentStatus,
  previousDeploymentId: Schema.optional(DeploymentId),
  createdAt: Schema.Finite,
});
export type Deployment = typeof Deployment.Type;

export const DeployInput = Schema.Struct({
  environmentId: EnvironmentId,
  version: Schema.NonEmptyString,
  manifest: DeploymentManifest,
});
export type DeployInput = typeof DeployInput.Type;

export const RollbackInput = Schema.Struct({
  environmentId: EnvironmentId,
  deploymentId: Schema.optional(DeploymentId),
});
export type RollbackInput = typeof RollbackInput.Type;

export const DomainStatus = Schema.Literals(["pending", "active"]);
export type DomainStatus = typeof DomainStatus.Type;

export const Domain = Schema.Struct({
  id: DomainId,
  environmentId: EnvironmentId,
  hostname: Hostname,
  status: DomainStatus,
  createdAt: Schema.Finite,
});
export type Domain = typeof Domain.Type;

export const CreateDomainInput = Schema.Struct({
  environmentId: EnvironmentId,
  hostname: Hostname,
});
export type CreateDomainInput = typeof CreateDomainInput.Type;

export const SecretProvider = Schema.Literals([
  "env",
  "vault",
  "aws-secrets-manager",
  "cloudflare",
]);
export type SecretProvider = typeof SecretProvider.Type;

/**
 * A reference to secret material held by an external provider.
 *
 * `locator` is intentionally absent from {@link SecretRefView}; API and UI
 * consumers only ever see a redacted hint.
 */
export const SecretRef = Schema.Struct({
  id: SecretRefId,
  projectId: ProjectId,
  environmentId: Schema.optional(EnvironmentId),
  name: Schema.NonEmptyString,
  provider: SecretProvider,
  locator: Schema.NonEmptyString,
  createdAt: Schema.Finite,
});
export type SecretRef = typeof SecretRef.Type;

export const CreateSecretRefInput = Schema.Struct({
  projectId: ProjectId,
  environmentId: Schema.optional(EnvironmentId),
  name: Schema.NonEmptyString,
  provider: SecretProvider,
  locator: Schema.NonEmptyString,
});
export type CreateSecretRefInput = typeof CreateSecretRefInput.Type;

export const SecretRefView = Schema.Struct({
  id: SecretRefId,
  projectId: ProjectId,
  environmentId: Schema.optional(EnvironmentId),
  name: Schema.NonEmptyString,
  provider: SecretProvider,
  locatorHint: Schema.String,
  createdAt: Schema.Finite,
});
export type SecretRefView = typeof SecretRefView.Type;

/** Turns a provider locator into a stable, non-reversible display hint. */
export const redactLocator = (locator: string): string => `••••${locator.slice(-4)}`;

export const toSecretRefView = (secret: SecretRef): SecretRefView =>
  SecretRefView.make({
    id: secret.id,
    projectId: secret.projectId,
    name: secret.name,
    provider: secret.provider,
    locatorHint: redactLocator(secret.locator),
    createdAt: secret.createdAt,
    ...(secret.environmentId === undefined
      ? {}
      : { environmentId: secret.environmentId }),
  });

export const UsageMetric = Schema.Literals([
  "monthlyActiveSessions",
  "interactions",
  "traces",
]);
export type UsageMetric = typeof UsageMetric.Type;

export const UsageRecord = Schema.Struct({
  id: UsageRecordId,
  appId: AppId,
  environmentId: Schema.optional(EnvironmentId),
  metric: UsageMetric,
  quantity: Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0))),
  period: UsagePeriod,
  recordedAt: Schema.Finite,
});
export type UsageRecord = typeof UsageRecord.Type;

export const RecordUsageInput = Schema.Struct({
  appId: AppId,
  environmentId: Schema.optional(EnvironmentId),
  metric: UsageMetric,
  quantity: Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0))),
  period: Schema.optional(UsagePeriod),
});
export type RecordUsageInput = typeof RecordUsageInput.Type;

export const UsageTotals = Schema.Struct({
  appId: AppId,
  environmentId: Schema.optional(EnvironmentId),
  period: UsagePeriod,
  monthlyActiveSessions: Schema.Int,
  interactions: Schema.Int,
  traces: Schema.Int,
  updatedAt: Schema.Finite,
});
export type UsageTotals = typeof UsageTotals.Type;

export const emptyUsageTotals = (
  appId: AppId,
  period: UsagePeriod,
  environmentId?: EnvironmentId,
): UsageTotals => ({
  appId,
  period,
  monthlyActiveSessions: 0,
  interactions: 0,
  traces: 0,
  updatedAt: 0,
  ...(environmentId === undefined ? {} : { environmentId }),
});

/** Adds one metric to a totals row without a dynamic index write. */
export const addUsage = (
  totals: UsageTotals,
  metric: UsageMetric,
  quantity: number,
  updatedAt: number,
): UsageTotals => {
  switch (metric) {
    case "monthlyActiveSessions":
      return {
        ...totals,
        monthlyActiveSessions: totals.monthlyActiveSessions + quantity,
        updatedAt,
      };
    case "interactions":
      return {
        ...totals,
        interactions: totals.interactions + quantity,
        updatedAt,
      };
    case "traces":
      return { ...totals, traces: totals.traces + quantity, updatedAt };
  }
};

export const usedOf = (totals: UsageTotals, metric: UsageMetric): number => {
  switch (metric) {
    case "monthlyActiveSessions":
      return totals.monthlyActiveSessions;
    case "interactions":
      return totals.interactions;
    case "traces":
      return totals.traces;
  }
};
