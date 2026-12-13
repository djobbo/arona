import { Context, Effect, Layer, Struct } from "effect";
import {
  currentUsagePeriod,
  toSecretRefView,
  usedOf,
  type App,
  type AppId,
  type CreateAppInput,
  type CreateDomainInput,
  type CreateEnvironmentInput,
  type CreateProjectInput,
  type CreateSecretRefInput,
  type DeployInput,
  type Deployment,
  type Domain,
  type Environment,
  type EnvironmentId,
  type PlanId,
  type Project,
  type ProjectId,
  type RecordUsageInput,
  type RollbackInput,
  type SecretRefView,
  type UsageMetric,
  type UsagePeriod,
  type UsageRecord,
  type UsageTotals,
} from "./domain";
import { type CloudError, cloudValidation, planLimitExceeded } from "./errors";
import { PlanCheck, InvoicePreview, planCheck, planFor, previewInvoice, usageLabel } from "./plan";
import { CloudStore, type ListDeploymentsInput } from "./store";

export interface UsageTotalsInput {
  readonly appId: AppId;
  readonly period?: UsagePeriod | undefined;
  readonly environmentId?: EnvironmentId | undefined;
}

export interface CheckPlanLimitInput {
  readonly appId: AppId;
  readonly metric: UsageMetric;
  readonly quantity: number;
  readonly period?: UsagePeriod | undefined;
}

export interface InvoicePreviewInput {
  readonly appId: AppId;
  readonly period?: UsagePeriod | undefined;
}

export interface UsageRecordsInput {
  readonly appId: AppId;
  readonly period?: UsagePeriod | undefined;
  readonly environmentId?: EnvironmentId | undefined;
  readonly limit?: number | undefined;
}

/**
 * The public control plane.
 *
 * It owns policy that spans records: app and environment quotas, plan usage
 * limits, and the provider-neutral invoice preview. The store underneath only
 * persists validated records.
 */
export class ControlPlane extends Context.Service<
  ControlPlane,
  {
    readonly createProject: (input: CreateProjectInput) => Effect.Effect<Project, CloudError>;
    readonly getProject: (id: ProjectId) => Effect.Effect<Project, CloudError>;
    readonly updatePlan: (projectId: ProjectId, plan: PlanId) => Effect.Effect<Project, CloudError>;

    readonly createApp: (input: CreateAppInput) => Effect.Effect<App, CloudError>;
    readonly getApp: (id: AppId) => Effect.Effect<App, CloudError>;
    readonly listApps: (projectId: ProjectId) => Effect.Effect<ReadonlyArray<App>, CloudError>;
    readonly createEnvironment: (
      input: CreateEnvironmentInput,
    ) => Effect.Effect<Environment, CloudError>;
    readonly getEnvironment: (id: EnvironmentId) => Effect.Effect<Environment, CloudError>;
    readonly listEnvironments: (
      appId: AppId,
    ) => Effect.Effect<ReadonlyArray<Environment>, CloudError>;

    readonly deploy: (input: DeployInput) => Effect.Effect<Deployment, CloudError>;
    readonly rollback: (input: RollbackInput) => Effect.Effect<Deployment, CloudError>;
    readonly listDeployments: (
      input: ListDeploymentsInput,
    ) => Effect.Effect<ReadonlyArray<Deployment>, CloudError>;

    readonly addDomain: (input: CreateDomainInput) => Effect.Effect<Domain, CloudError>;
    readonly listDomains: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<ReadonlyArray<Domain>, CloudError>;

    /** Returns only the redacted view; secret locators never leave the store. */
    readonly addSecretRef: (
      input: CreateSecretRefInput,
    ) => Effect.Effect<SecretRefView, CloudError>;
    readonly listSecretRefs: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<SecretRefView>, CloudError>;

    readonly checkPlanLimit: (input: CheckPlanLimitInput) => Effect.Effect<PlanCheck, CloudError>;
    /** Records usage after enforcing the plan's hard cap. */
    readonly recordUsage: (input: RecordUsageInput) => Effect.Effect<UsageTotals, CloudError>;
    readonly usageTotals: (input: UsageTotalsInput) => Effect.Effect<UsageTotals, CloudError>;
    readonly usageRecords: (
      input: UsageRecordsInput,
    ) => Effect.Effect<ReadonlyArray<UsageRecord>, CloudError>;
    readonly invoicePreview: (
      input: InvoicePreviewInput,
    ) => Effect.Effect<InvoicePreview, CloudError>;
  }
>()("arona/cloud/ControlPlane") {}

const controlPlane = Effect.fnUntraced(function* (): Effect.fn.Return<
  ControlPlane["Service"],
  CloudError,
  CloudStore
> {
  const store = yield* CloudStore;

  const planOf = (projectId: ProjectId) =>
    store.getProject(projectId).pipe(Effect.map((project) => project.plan));

  const createProject = Effect.fnUntraced(function* (
    input: CreateProjectInput,
  ): Effect.fn.Return<Project, CloudError> {
    return yield* store.createProject(input);
  });

  const getProject = Effect.fnUntraced(function* (
    id: ProjectId,
  ): Effect.fn.Return<Project, CloudError> {
    return yield* store.getProject(id);
  });

  const updatePlan = Effect.fnUntraced(function* (
    projectId: ProjectId,
    plan: PlanId,
  ): Effect.fn.Return<Project, CloudError> {
    return yield* store.updatePlan(projectId, plan);
  });

  const createApp = Effect.fnUntraced(function* (
    input: CreateAppInput,
  ): Effect.fn.Return<App, CloudError> {
    const project = yield* store.getProject(input.projectId);
    const apps = yield* store.listApps(input.projectId);
    const limit = planFor(project.plan).maxApps;
    if (apps.length >= limit) {
      return yield* planLimitExceeded(
        "apps",
        limit,
        apps.length,
        1,
        `The ${project.plan} plan allows ${limit} apps`,
      );
    }
    return yield* store.createApp(input);
  });

  const listApps = Effect.fnUntraced(function* (
    projectId: ProjectId,
  ): Effect.fn.Return<ReadonlyArray<App>, CloudError> {
    return yield* store.listApps(projectId);
  });

  const getApp = Effect.fnUntraced(function* (id: AppId): Effect.fn.Return<App, CloudError> {
    return yield* store.getApp(id);
  });

  const createEnvironment = Effect.fnUntraced(function* (
    input: CreateEnvironmentInput,
  ): Effect.fn.Return<Environment, CloudError> {
    const app = yield* store.getApp(input.appId);
    const plan = yield* planOf(app.projectId);
    const environments = yield* store.listEnvironments(input.appId);
    const limit = planFor(plan).maxEnvironmentsPerApp;
    if (environments.length >= limit) {
      return yield* planLimitExceeded(
        "environments",
        limit,
        environments.length,
        1,
        `The ${plan} plan allows ${limit} environments per app`,
      );
    }
    return yield* store.createEnvironment(input);
  });

  const listEnvironments = Effect.fnUntraced(function* (
    appId: AppId,
  ): Effect.fn.Return<ReadonlyArray<Environment>, CloudError> {
    // Resolve the app first so a missing app is a 404, not an empty list.
    yield* store.getApp(appId);
    return yield* store.listEnvironments(appId);
  });

  const getEnvironment = Effect.fnUntraced(function* (
    id: EnvironmentId,
  ): Effect.fn.Return<Environment, CloudError> {
    return yield* store.getEnvironment(id);
  });

  const deploy = Effect.fnUntraced(function* (
    input: DeployInput,
  ): Effect.fn.Return<Deployment, CloudError> {
    return yield* store.deploy(input);
  });

  const rollback = Effect.fnUntraced(function* (
    input: RollbackInput,
  ): Effect.fn.Return<Deployment, CloudError> {
    return yield* store.rollback(input);
  });

  const listDeployments = Effect.fnUntraced(function* (
    input: ListDeploymentsInput,
  ): Effect.fn.Return<ReadonlyArray<Deployment>, CloudError> {
    yield* store.getEnvironment(input.environmentId);
    return yield* store.listDeployments(input);
  });

  const addDomain = Effect.fnUntraced(function* (
    input: CreateDomainInput,
  ): Effect.fn.Return<Domain, CloudError> {
    return yield* store.addDomain(input);
  });

  const listDomains = Effect.fnUntraced(function* (
    environmentId: EnvironmentId,
  ): Effect.fn.Return<ReadonlyArray<Domain>, CloudError> {
    yield* store.getEnvironment(environmentId);
    return yield* store.listDomains(environmentId);
  });

  const addSecretRef = Effect.fnUntraced(function* (
    input: CreateSecretRefInput,
  ): Effect.fn.Return<SecretRefView, CloudError> {
    const secret = yield* store.addSecretRef(input);
    return toSecretRefView(secret);
  });

  const listSecretRefs = Effect.fnUntraced(function* (
    projectId: ProjectId,
  ): Effect.fn.Return<ReadonlyArray<SecretRefView>, CloudError> {
    const secrets = yield* store.listSecretRefs(projectId);
    return secrets.map(toSecretRefView);
  });

  const checkPlanLimit = Effect.fnUntraced(function* (
    input: CheckPlanLimitInput,
  ): Effect.fn.Return<PlanCheck, CloudError> {
    if (input.quantity <= 0) {
      return yield* cloudValidation("Usage quantity must be a positive integer", "quantity");
    }
    const period = input.period ?? currentUsagePeriod();
    const app = yield* store.getApp(input.appId);
    const plan = yield* planOf(app.projectId);
    const totals = yield* store.usageTotals({ appId: input.appId, period });
    return planCheck(plan, input.metric, usedOf(totals, input.metric), input.quantity);
  });

  const recordUsage = Effect.fnUntraced(function* (
    input: RecordUsageInput,
  ): Effect.fn.Return<UsageTotals, CloudError> {
    const period = input.period ?? currentUsagePeriod();
    const check = yield* checkPlanLimit({
      appId: input.appId,
      metric: input.metric,
      quantity: input.quantity,
      period,
    });
    if (!check.allowed && check.limit !== null) {
      return yield* planLimitExceeded(
        input.metric,
        check.limit,
        check.current,
        check.requested,
        `Recording ${check.requested} ${usageLabel(check.metric)} would exceed the ${check.plan} plan limit of ${check.limit} (${check.current} already used)`,
      );
    }
    return yield* store.recordUsage({ ...input, period });
  });

  const usageTotals = Effect.fnUntraced(function* (
    input: UsageTotalsInput,
  ): Effect.fn.Return<UsageTotals, CloudError> {
    return yield* store.usageTotals({
      appId: input.appId,
      period: input.period ?? currentUsagePeriod(),
      ...(input.environmentId === undefined ? {} : { environmentId: input.environmentId }),
    });
  });

  const usageRecords = Effect.fnUntraced(function* (
    input: UsageRecordsInput,
  ): Effect.fn.Return<ReadonlyArray<UsageRecord>, CloudError> {
    return yield* store.listUsageRecords({
      appId: input.appId,
      period: input.period ?? currentUsagePeriod(),
      ...(input.environmentId === undefined ? {} : { environmentId: input.environmentId }),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
    });
  });

  const invoicePreview = Effect.fnUntraced(function* (
    input: InvoicePreviewInput,
  ): Effect.fn.Return<InvoicePreview, CloudError> {
    const period = input.period ?? currentUsagePeriod();
    const app = yield* store.getApp(input.appId);
    const plan = yield* planOf(app.projectId);
    const totals = yield* store.usageTotals({ appId: input.appId, period });
    return previewInvoice(plan, period, input.appId, totals);
  });

  return ControlPlane.of({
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
    listDeployments,
    addDomain,
    listDomains,
    addSecretRef,
    listSecretRefs,
    checkPlanLimit,
    recordUsage,
    usageTotals,
    usageRecords,
    invoicePreview,
  });
});

export const layer = Layer.effect(ControlPlane, controlPlane());

export const make = controlPlane;

const operations = {
  projects: [
    "createProject",
    "getProject",
    "updatePlan",
    "createApp",
    "getApp",
    "listApps",
    "createEnvironment",
    "getEnvironment",
    "listEnvironments",
    "addDomain",
    "listDomains",
  ],
  deployments: ["deploy", "rollback", "listDeployments"],
  usage: ["checkPlanLimit", "recordUsage", "usageTotals", "usageRecords", "invoicePreview"],
  secrets: ["addSecretRef", "listSecretRefs"],
} as const satisfies Record<string, ReadonlyArray<keyof ControlPlane["Service"]>>;

/** The project, app, environment, and domain lifecycle. */
export type Projects = Pick<ControlPlane["Service"], (typeof operations.projects)[number]>;

/** Shipping a version and rolling an environment back to an earlier one. */
export type Deployments = Pick<ControlPlane["Service"], (typeof operations.deployments)[number]>;

/** Plan limits, usage records, and the provider-neutral invoice preview. */
export type Usage = Pick<ControlPlane["Service"], (typeof operations.usage)[number]>;

/** Secret references, exposed only as redacted views. */
export type Secrets = Pick<ControlPlane["Service"], (typeof operations.secrets)[number]>;

/** The control plane split by job, so each caller receives only what it needs. */
export interface ControlPlaneProjections {
  readonly projects: Projects;
  readonly deployments: Deployments;
  readonly usage: Usage;
  readonly secrets: Secrets;
}

/** Narrows a control plane to per-job views that delegate to the same service. */
export const projectControlPlane = (
  controlPlane: ControlPlane["Service"],
): ControlPlaneProjections => ({
  projects: Struct.pick(controlPlane, operations.projects),
  deployments: Struct.pick(controlPlane, operations.deployments),
  usage: Struct.pick(controlPlane, operations.usage),
  secrets: Struct.pick(controlPlane, operations.secrets),
});
