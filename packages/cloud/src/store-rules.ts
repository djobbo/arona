import { Data, Option, Result } from "effect";
import {
  type AppId,
  type Deployment,
  type DeploymentId,
  type DomainId,
  type EnvironmentId,
  type Hostname,
  type ProjectId,
  type SecretRefId,
  type Slug,
} from "./domain";
import { cloudConflict, cloudNotFound, type Entity } from "./errors";
import type { StoreError } from "./store";

/** Why a store refused a write; {@link storeRuleError} maps it to the API error. */
export type StoreRuleFailure = Data.TaggedEnum<{
  NotFound: { readonly entity: Entity; readonly id: string };
  ProjectSlugTaken: { readonly slug: Slug };
  AppSlugTaken: { readonly slug: Slug };
  EnvironmentNameTaken: { readonly name: string };
  EnvironmentOfOtherApp: { readonly environmentId: EnvironmentId };
  EnvironmentOfOtherProject: { readonly environmentId: EnvironmentId };
  SecretNameTaken: { readonly name: string };
  HostnameTaken: { readonly hostname: Hostname };
  NoActiveDeployment: { readonly environmentId: EnvironmentId };
  NoPreviousDeployment: { readonly currentDeploymentId: DeploymentId };
  RollbackAcrossEnvironments: { readonly deploymentId: DeploymentId };
  DeploymentAlreadyActive: { readonly deploymentId: DeploymentId };
}>;

export const StoreRuleFailure = Data.taggedEnum<StoreRuleFailure>();

export const storeRuleError = (failure: StoreRuleFailure): StoreError =>
  StoreRuleFailure.$match(failure, {
    NotFound: ({ entity, id }) => cloudNotFound(entity, id),
    ProjectSlugTaken: ({ slug }) =>
      cloudConflict("project", "slug", slug, `Project slug ${slug} is already in use`),
    AppSlugTaken: ({ slug }) =>
      cloudConflict("app", "slug", slug, `App slug ${slug} is already in use in this project`),
    EnvironmentNameTaken: ({ name }) =>
      cloudConflict("environment", "name", name, `Environment ${name} already exists for this app`),
    EnvironmentOfOtherApp: ({ environmentId }) =>
      cloudConflict(
        "environment",
        "appId",
        environmentId,
        "Environment does not belong to this app",
      ),
    EnvironmentOfOtherProject: ({ environmentId }) =>
      cloudConflict(
        "secret",
        "environmentId",
        environmentId,
        "Environment does not belong to this project",
      ),
    SecretNameTaken: ({ name }) =>
      cloudConflict("secret", "name", name, `Secret ${name} already exists in this project`),
    HostnameTaken: ({ hostname }) =>
      cloudConflict(
        "domain",
        "hostname",
        hostname,
        `Hostname ${hostname} is already attached to an environment`,
      ),
    NoActiveDeployment: ({ environmentId }) =>
      cloudConflict(
        "deployment",
        "current",
        environmentId,
        "Environment has no active deployment to roll back",
      ),
    NoPreviousDeployment: ({ currentDeploymentId }) =>
      cloudConflict(
        "deployment",
        "previous",
        currentDeploymentId,
        "No previous deployment is available for rollback",
      ),
    RollbackAcrossEnvironments: ({ deploymentId }) =>
      cloudConflict(
        "deployment",
        "environmentId",
        deploymentId,
        "A deployment can only be rolled back inside its own environment",
      ),
    DeploymentAlreadyActive: ({ deploymentId }) =>
      cloudConflict("deployment", "deploymentId", deploymentId, "Deployment is already active"),
  });

export interface ProjectAdmission {
  readonly slug: Slug;
  readonly slugOwner: Option.Option<ProjectId>;
}

export const admitProject = (facts: ProjectAdmission): Result.Result<void, StoreRuleFailure> =>
  Option.isSome(facts.slugOwner)
    ? Result.fail(StoreRuleFailure.ProjectSlugTaken({ slug: facts.slug }))
    : Result.void;

export interface AppAdmission {
  readonly projectId: ProjectId;
  readonly projectExists: boolean;
  readonly slug: Slug;
  readonly slugOwner: Option.Option<AppId>;
}

export const admitApp = (facts: AppAdmission): Result.Result<void, StoreRuleFailure> => {
  if (!facts.projectExists) {
    return Result.fail(StoreRuleFailure.NotFound({ entity: "project", id: facts.projectId }));
  }

  if (Option.isSome(facts.slugOwner)) {
    return Result.fail(StoreRuleFailure.AppSlugTaken({ slug: facts.slug }));
  }
  return Result.void;
};

export interface EnvironmentAdmission {
  readonly appId: AppId;
  readonly appExists: boolean;
  readonly name: string;
  readonly nameOwner: Option.Option<EnvironmentId>;
}

export const admitEnvironment = (
  facts: EnvironmentAdmission,
): Result.Result<void, StoreRuleFailure> => {
  if (!facts.appExists) {
    return Result.fail(StoreRuleFailure.NotFound({ entity: "app", id: facts.appId }));
  }

  if (Option.isSome(facts.nameOwner)) {
    return Result.fail(StoreRuleFailure.EnvironmentNameTaken({ name: facts.name }));
  }
  return Result.void;
};

export interface DomainAdmission {
  readonly environmentId: EnvironmentId;
  readonly environmentExists: boolean;
  readonly hostname: Hostname;
  readonly hostnameOwner: Option.Option<DomainId>;
}

export const admitDomain = (facts: DomainAdmission): Result.Result<void, StoreRuleFailure> => {
  if (!facts.environmentExists) {
    return Result.fail(
      StoreRuleFailure.NotFound({ entity: "environment", id: facts.environmentId }),
    );
  }

  if (Option.isSome(facts.hostnameOwner)) {
    return Result.fail(StoreRuleFailure.HostnameTaken({ hostname: facts.hostname }));
  }
  return Result.void;
};

export interface SecretAdmission {
  readonly projectId: ProjectId;
  readonly projectExists: boolean;
  /** Set when the secret is scoped to one environment. */
  readonly environmentId?: EnvironmentId;
  readonly environmentExists: boolean;
  /** The project owning that environment, when both rows exist. */
  readonly environmentProject: Option.Option<ProjectId>;
  readonly name: string;
  readonly nameOwner: Option.Option<SecretRefId>;
}

export const admitSecret = (facts: SecretAdmission): Result.Result<void, StoreRuleFailure> => {
  if (!facts.projectExists) {
    return Result.fail(StoreRuleFailure.NotFound({ entity: "project", id: facts.projectId }));
  }

  if (facts.environmentId !== undefined) {
    if (!facts.environmentExists) {
      return Result.fail(
        StoreRuleFailure.NotFound({ entity: "environment", id: facts.environmentId }),
      );
    }

    if (Option.getOrUndefined(facts.environmentProject) !== facts.projectId) {
      return Result.fail(
        StoreRuleFailure.EnvironmentOfOtherProject({ environmentId: facts.environmentId }),
      );
    }
  }

  if (Option.isSome(facts.nameOwner)) {
    return Result.fail(StoreRuleFailure.SecretNameTaken({ name: facts.name }));
  }
  return Result.void;
};

export interface DeployFacts {
  readonly environmentId: EnvironmentId;
  /** The owning app, present only when the environment row exists. */
  readonly environmentAppId: Option.Option<AppId>;
  /** The deployment the environment currently points at, when its row exists. */
  readonly previous: Option.Option<Deployment>;
}

export interface DeployPlan {
  readonly appId: AppId;
  readonly environmentId: EnvironmentId;
  readonly previousDeploymentId?: DeploymentId;
}

export const planDeploy = (facts: DeployFacts): Result.Result<DeployPlan, StoreRuleFailure> => {
  if (Option.isNone(facts.environmentAppId)) {
    return Result.fail(
      StoreRuleFailure.NotFound({ entity: "environment", id: facts.environmentId }),
    );
  }

  const previous = Option.getOrUndefined(facts.previous);
  return Result.succeed({
    appId: facts.environmentAppId.value,
    environmentId: facts.environmentId,
    ...(previous === undefined ? {} : { previousDeploymentId: previous.id }),
  });
};

export interface RollbackFacts {
  readonly environmentId: EnvironmentId;
  readonly environmentExists: boolean;
  readonly currentDeploymentId?: DeploymentId;
  /** The row the environment points at, when it can be loaded. */
  readonly current: Option.Option<Deployment>;
  /** Set when the caller names a target instead of taking the previous one. */
  readonly requestedDeploymentId?: DeploymentId;
}

export interface RollbackPlan {
  readonly environmentId: EnvironmentId;
  readonly current: Deployment;
  readonly targetId: DeploymentId;
}

export const planRollback = (
  facts: RollbackFacts,
): Result.Result<RollbackPlan, StoreRuleFailure> => {
  if (!facts.environmentExists) {
    return Result.fail(
      StoreRuleFailure.NotFound({ entity: "environment", id: facts.environmentId }),
    );
  }

  if (facts.currentDeploymentId === undefined) {
    return Result.fail(StoreRuleFailure.NoActiveDeployment({ environmentId: facts.environmentId }));
  }

  if (Option.isNone(facts.current)) {
    return Result.fail(
      StoreRuleFailure.NotFound({ entity: "deployment", id: facts.currentDeploymentId }),
    );
  }

  const current = facts.current.value;
  const targetId = facts.requestedDeploymentId ?? current.previousDeploymentId;
  if (targetId === undefined) {
    return Result.fail(StoreRuleFailure.NoPreviousDeployment({ currentDeploymentId: current.id }));
  }
  return Result.succeed({ environmentId: facts.environmentId, current, targetId });
};

export interface RollbackAdmission {
  readonly plan: RollbackPlan;
  /** The target row, when the caller could load it. */
  readonly target: Option.Option<Deployment>;
}

export const admitRollback = (
  facts: RollbackAdmission,
): Result.Result<Deployment, StoreRuleFailure> => {
  const target = Option.getOrUndefined(facts.target);
  if (target === undefined) {
    return Result.fail(
      StoreRuleFailure.NotFound({ entity: "deployment", id: facts.plan.targetId }),
    );
  }

  if (target.environmentId !== facts.plan.environmentId) {
    return Result.fail(StoreRuleFailure.RollbackAcrossEnvironments({ deploymentId: target.id }));
  }

  if (target.id === facts.plan.current.id) {
    return Result.fail(StoreRuleFailure.DeploymentAlreadyActive({ deploymentId: target.id }));
  }
  return Result.succeed(target);
};

export interface UsageScopeFacts {
  readonly appId: AppId;
  readonly appExists: boolean;
  /** Set when usage is scoped to one environment. */
  readonly environmentId?: EnvironmentId;
  readonly environmentExists: boolean;
  /** The app owning that environment, when both rows exist. */
  readonly environmentApp: Option.Option<AppId>;
}

export const admitUsageScope = (facts: UsageScopeFacts): Result.Result<void, StoreRuleFailure> => {
  if (!facts.appExists) {
    return Result.fail(StoreRuleFailure.NotFound({ entity: "app", id: facts.appId }));
  }

  if (facts.environmentId !== undefined) {
    if (!facts.environmentExists) {
      return Result.fail(
        StoreRuleFailure.NotFound({ entity: "environment", id: facts.environmentId }),
      );
    }

    if (Option.getOrUndefined(facts.environmentApp) !== facts.appId) {
      return Result.fail(
        StoreRuleFailure.EnvironmentOfOtherApp({ environmentId: facts.environmentId }),
      );
    }
  }
  return Result.void;
};
