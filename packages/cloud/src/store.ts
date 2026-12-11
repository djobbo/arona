import { Context, type Effect } from "effect";
import type {
  App,
  AppId,
  CreateAppInput,
  CreateDomainInput,
  CreateEnvironmentInput,
  CreateProjectInput,
  CreateSecretRefInput,
  DeployInput,
  Deployment,
  DeploymentId,
  Domain,
  Environment,
  EnvironmentId,
  PlanId,
  Project,
  ProjectId,
  RecordUsageInput,
  RollbackInput,
  SecretRef,
  UsagePeriod,
  UsageRecord,
  UsageTotals,
} from "./domain";
import type {
  CloudConflict,
  CloudNotFound,
  CloudStoreError,
  CloudValidation,
} from "./errors";

/** Errors a store records without consulting a plan. */
export type StoreError =
  | CloudNotFound
  | CloudConflict
  | CloudValidation
  | CloudStoreError;

export interface ListDeploymentsInput {
  readonly environmentId: EnvironmentId;
  /** Newest first. Defaults to 50 and is capped by the implementation. */
  readonly limit?: number | undefined;
}

export interface UsageTotalsQuery {
  readonly appId: AppId;
  readonly period: UsagePeriod;
  readonly environmentId?: EnvironmentId | undefined;
}

export interface UsageRecordsQuery {
  readonly appId: AppId;
  readonly period: UsagePeriod;
  readonly environmentId?: EnvironmentId | undefined;
  /** Newest first. Defaults to 100 and is capped by the implementation. */
  readonly limit?: number | undefined;
}

/**
 * Persistence boundary for the control plane.
 *
 * The control plane owns plan policy. A store only validates ownership and
 * uniqueness, persists records, and maintains usage aggregates. Two
 * implementations ship in this package: an in-memory store for tests and local
 * development, and an Effect SQL store that is independent of any driver.
 */
export class CloudStore extends Context.Service<
  CloudStore,
  {
    readonly createProject: (
      input: CreateProjectInput,
    ) => Effect.Effect<Project, StoreError>;
    readonly getProject: (id: ProjectId) => Effect.Effect<Project, StoreError>;
    readonly updatePlan: (
      projectId: ProjectId,
      plan: PlanId,
    ) => Effect.Effect<Project, StoreError>;

    readonly createApp: (input: CreateAppInput) => Effect.Effect<App, StoreError>;
    readonly getApp: (id: AppId) => Effect.Effect<App, StoreError>;
    readonly listApps: (projectId: ProjectId) => Effect.Effect<ReadonlyArray<App>, StoreError>;

    readonly createEnvironment: (
      input: CreateEnvironmentInput,
    ) => Effect.Effect<Environment, StoreError>;
    readonly getEnvironment: (
      id: EnvironmentId,
    ) => Effect.Effect<Environment, StoreError>;
    readonly listEnvironments: (
      appId: AppId,
    ) => Effect.Effect<ReadonlyArray<Environment>, StoreError>;

    readonly deploy: (input: DeployInput) => Effect.Effect<Deployment, StoreError>;
    readonly rollback: (
      input: RollbackInput,
    ) => Effect.Effect<Deployment, StoreError>;
    readonly getDeployment: (
      id: DeploymentId,
    ) => Effect.Effect<Deployment, StoreError>;
    readonly listDeployments: (
      input: ListDeploymentsInput,
    ) => Effect.Effect<ReadonlyArray<Deployment>, StoreError>;

    readonly addDomain: (input: CreateDomainInput) => Effect.Effect<Domain, StoreError>;
    readonly listDomains: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<ReadonlyArray<Domain>, StoreError>;

    readonly addSecretRef: (
      input: CreateSecretRefInput,
    ) => Effect.Effect<SecretRef, StoreError>;
    readonly listSecretRefs: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<SecretRef>, StoreError>;

    /** Adds usage to the app and, when supplied, environment aggregates. */
    readonly recordUsage: (
      input: RecordUsageInput,
    ) => Effect.Effect<UsageTotals, StoreError>;
    readonly usageTotals: (
      query: UsageTotalsQuery,
    ) => Effect.Effect<UsageTotals, StoreError>;
    readonly listUsageRecords: (
      query: UsageRecordsQuery,
    ) => Effect.Effect<ReadonlyArray<UsageRecord>, StoreError>;
  }
>()("arona/cloud/CloudStore") {}

export const DEFAULT_DEPLOYMENT_LIMIT = 50;
export const MAX_DEPLOYMENT_LIMIT = 100;
export const DEFAULT_USAGE_RECORD_LIMIT = 100;
export const MAX_USAGE_RECORD_LIMIT = 500;
