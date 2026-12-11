import { Schema } from "effect";
import {
  App,
  AppId,
  Deployment,
  DeploymentId,
  DeploymentManifest,
  Domain,
  Environment,
  EnvironmentId,
  Hostname,
  Project,
  ProjectId,
  SecretProvider,
  SecretRefView,
  Slug,
  UsageMetric,
  UsagePeriod,
  UsageRecord,
  UsageTotals,
} from "./domain";
import { CloudErrorSchemas } from "./errors";
import {
  InvoicePreview,
  PlanCheck,
} from "./plan";
import { BearerAuth } from "./auth";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  OpenApi,
} from "effect/http-api";

const CreateAppPayload = Schema.Struct({
  name: Schema.NonEmptyString,
  slug: Slug,
});

const CreateEnvironmentPayload = Schema.Struct({
  name: Schema.NonEmptyString,
});

const DeployPayload = Schema.Struct({
  version: Schema.NonEmptyString,
  manifest: DeploymentManifest,
});

const RollbackPayload = Schema.Struct({
  deploymentId: Schema.optional(DeploymentId),
});

const RecordUsagePayload = Schema.Struct({
  metric: UsageMetric,
  quantity: Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0))),
  period: Schema.optional(UsagePeriod),
  environmentId: Schema.optional(EnvironmentId),
});

const CreateSecretPayload = Schema.Struct({
  name: Schema.NonEmptyString,
  provider: SecretProvider,
  locator: Schema.NonEmptyString,
  environmentId: Schema.optional(EnvironmentId),
});

const CreateDomainPayload = Schema.Struct({
  hostname: Hostname,
});

const UsageQuery = Schema.Struct({
  period: Schema.optional(UsagePeriod),
  environmentId: Schema.optional(EnvironmentId),
});

const InvoiceQuery = Schema.Struct({
  period: Schema.optional(UsagePeriod),
});

const UsageRecordsQuery = Schema.Struct({
  period: Schema.optional(UsagePeriod),
  environmentId: Schema.optional(EnvironmentId),
  limit: Schema.optional(Schema.Int),
});

const DeploymentQuery = Schema.Struct({
  limit: Schema.optional(Schema.Int),
});

const Health = Schema.Struct({ status: Schema.Literal("ok") });

const errors = [...CloudErrorSchemas];

/**
 * Typed control-plane routes.
 *
 * Errors are schema-backed classes with `httpApiStatus`, so the HTTP layer maps
 * them to 400/402/404/409/500 without a switch on tags. Authentication is the
 * group middleware, not a provider-specific handler.
 */
export class ControlApi extends HttpApiGroup.make("control")
  .add(
    HttpApiEndpoint.get("getProject", "/projects/:projectId", {
      params: { projectId: ProjectId },
      success: Project,
      error: errors,
    }),
    HttpApiEndpoint.post("createApp", "/projects/:projectId/apps", {
      params: { projectId: ProjectId },
      payload: CreateAppPayload,
      success: App,
      error: errors,
    }),
    HttpApiEndpoint.get("listApps", "/projects/:projectId/apps", {
      params: { projectId: ProjectId },
      success: Schema.Array(App),
      error: errors,
    }),
    HttpApiEndpoint.post("createEnvironment", "/apps/:appId/environments", {
      params: { appId: AppId },
      payload: CreateEnvironmentPayload,
      success: Environment,
      error: errors,
    }),
    HttpApiEndpoint.get("listEnvironments", "/apps/:appId/environments", {
      params: { appId: AppId },
      success: Schema.Array(Environment),
      error: errors,
    }),
    HttpApiEndpoint.post(
      "deploy",
      "/environments/:environmentId/deployments",
      {
        params: { environmentId: EnvironmentId },
        payload: DeployPayload,
        success: Deployment,
        error: errors,
      },
    ),
    HttpApiEndpoint.post(
      "rollback",
      "/environments/:environmentId/rollback",
      {
        params: { environmentId: EnvironmentId },
        payload: RollbackPayload,
        success: Deployment,
        error: errors,
      },
    ),
    HttpApiEndpoint.get(
      "listDeployments",
      "/environments/:environmentId/deployments",
      {
        params: { environmentId: EnvironmentId },
        query: DeploymentQuery,
        success: Schema.Array(Deployment),
        error: errors,
      },
    ),
    HttpApiEndpoint.post("recordUsage", "/apps/:appId/usage", {
      params: { appId: AppId },
      payload: RecordUsagePayload,
      success: UsageTotals,
      error: errors,
    }),
    HttpApiEndpoint.get("getUsage", "/apps/:appId/usage", {
      params: { appId: AppId },
      query: UsageQuery,
      success: UsageTotals,
      error: errors,
    }),
    HttpApiEndpoint.get("getUsageRecords", "/apps/:appId/usage/records", {
      params: { appId: AppId },
      query: UsageRecordsQuery,
      success: Schema.Array(UsageRecord),
      error: errors,
    }),
    HttpApiEndpoint.get("getInvoice", "/apps/:appId/invoice", {
      params: { appId: AppId },
      query: InvoiceQuery,
      success: InvoicePreview,
      error: errors,
    }),
    HttpApiEndpoint.post("addSecret", "/projects/:projectId/secrets", {
      params: { projectId: ProjectId },
      payload: CreateSecretPayload,
      success: SecretRefView,
      error: errors,
    }),
    HttpApiEndpoint.get("listSecrets", "/projects/:projectId/secrets", {
      params: { projectId: ProjectId },
      success: Schema.Array(SecretRefView),
      error: errors,
    }),
    HttpApiEndpoint.post(
      "addDomain",
      "/environments/:environmentId/domains",
      {
        params: { environmentId: EnvironmentId },
        payload: CreateDomainPayload,
        success: Domain,
        error: errors,
      },
    ),
    HttpApiEndpoint.get(
      "listDomains",
      "/environments/:environmentId/domains",
      {
        params: { environmentId: EnvironmentId },
        success: Schema.Array(Domain),
        error: errors,
      },
    ),
  )
  .prefix("/v1")
  .middleware(BearerAuth)
  .annotateMerge(
    OpenApi.annotations({
      title: "Control plane",
      description: "Projects, apps, environments, deployments, usage and billing previews.",
    }),
  ) {}

export class SystemApi extends HttpApiGroup.make("system", {
  topLevel: true,
}).add(
  HttpApiEndpoint.get("health", "/health", {
    success: Health,
  }),
) {}

export class CloudApi extends HttpApi.make("arona-cloud")
  .add(ControlApi)
  .add(SystemApi)
  .annotateMerge(
    OpenApi.annotations({
      title: "Arona Cloud",
      version: "0.0.3",
      description:
        "A provider-neutral control plane for Arona apps. Authentication is a pluggable bearer verifier.",
    }),
  ) {}

/** The generated OpenAPI document. Contains no server-only values. */
export const openApi = () => OpenApi.fromApi(CloudApi);

/**
 * Records a request body for usage without exposing a second HTTP route in the
 * examples. Exported for schema reuse by generated clients and documentation.
 */
export const schemas = {
  CreateAppPayload,
  CreateEnvironmentPayload,
  DeployPayload,
  RollbackPayload,
  RecordUsagePayload,
  CreateSecretPayload,
  CreateDomainPayload,
  UsageQuery,
  UsageRecordsQuery,
  InvoiceQuery,
  DeploymentQuery,
  Health,
  Project,
  App,
  Environment,
  Deployment,
  Domain,
  SecretRefView,
  UsageTotals,
  InvoicePreview,
  PlanCheck,
} as const;
