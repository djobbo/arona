import { Array, Chunk, Effect, HashMap, Layer, Option, Ref, Result, pipe } from "effect";
import {
  addUsage,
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
  type App,
  type AppId,
  type CreateAppInput,
  type CreateDomainInput,
  type CreateEnvironmentInput,
  type CreateProjectInput,
  type CreateSecretRefInput,
  type DeployInput,
  type Deployment,
  type DeploymentId,
  type Domain,
  type Environment,
  type EnvironmentId,
  type PlanId,
  type Project,
  type ProjectId,
  type RecordUsageInput,
  type RollbackInput,
  type SecretRef,
  type SecretRefId,
  type UsagePeriod,
  type UsageRecord,
  type UsageRecordId,
  type UsageTotals,
} from "./domain";
import { cloudNotFound } from "./errors";
import {
  CloudStore,
  type ListDeploymentsInput,
  type StoreError,
  type UsageRecordsQuery,
  type UsageTotalsQuery,
} from "./store";
import { deploymentLimit, usageRecordLimit } from "./limits";
import {
  admitApp,
  admitDomain,
  admitEnvironment,
  admitProject,
  admitRollback,
  admitSecret,
  admitUsageScope,
  planDeploy,
  planRollback,
  storeRuleError,
  type StoreRuleFailure,
} from "./store-rules";

interface MemoryState {
  readonly projects: HashMap.HashMap<ProjectId, Project>;
  readonly projectsBySlug: HashMap.HashMap<string, ProjectId>;
  readonly apps: HashMap.HashMap<AppId, App>;
  readonly appIdsByProject: HashMap.HashMap<ProjectId, Chunk.Chunk<AppId>>;
  readonly appSlugs: HashMap.HashMap<string, AppId>;
  readonly environments: HashMap.HashMap<EnvironmentId, Environment>;
  readonly environmentIdsByApp: HashMap.HashMap<AppId, Chunk.Chunk<EnvironmentId>>;
  readonly environmentNames: HashMap.HashMap<string, EnvironmentId>;
  readonly deployments: HashMap.HashMap<DeploymentId, Deployment>;
  readonly deploymentOrder: HashMap.HashMap<EnvironmentId, Chunk.Chunk<DeploymentId>>;
  readonly domains: HashMap.HashMap<string, Domain>;
  readonly domainIdsByEnvironment: HashMap.HashMap<EnvironmentId, Chunk.Chunk<string>>;
  readonly secrets: HashMap.HashMap<string, SecretRef>;
  readonly secretIdsByProject: HashMap.HashMap<ProjectId, Chunk.Chunk<string>>;
  readonly secretsByName: HashMap.HashMap<string, SecretRefId>;
  readonly usage: HashMap.HashMap<string, UsageTotals>;
  readonly usageRecords: HashMap.HashMap<UsageRecordId, UsageRecord>;
  readonly usageRecordIdsByAppPeriod: HashMap.HashMap<string, Chunk.Chunk<UsageRecordId>>;
  readonly usageRecordIdsByAppPeriodEnvironment: HashMap.HashMap<
    string,
    Chunk.Chunk<UsageRecordId>
  >;
}

const emptyState = (): MemoryState => ({
  projects: HashMap.empty(),
  projectsBySlug: HashMap.empty(),
  apps: HashMap.empty(),
  appIdsByProject: HashMap.empty(),
  appSlugs: HashMap.empty(),
  environments: HashMap.empty(),
  environmentIdsByApp: HashMap.empty(),
  environmentNames: HashMap.empty(),
  deployments: HashMap.empty(),
  deploymentOrder: HashMap.empty(),
  domains: HashMap.empty(),
  domainIdsByEnvironment: HashMap.empty(),
  secrets: HashMap.empty(),
  secretIdsByProject: HashMap.empty(),
  secretsByName: HashMap.empty(),
  usage: HashMap.empty(),
  usageRecords: HashMap.empty(),
  usageRecordIdsByAppPeriod: HashMap.empty(),
  usageRecordIdsByAppPeriodEnvironment: HashMap.empty(),
});

const collect = <K, A>(ids: Iterable<K>, values: HashMap.HashMap<K, A>): ReadonlyArray<A> =>
  pipe(
    Array.fromIterable(ids),
    Array.map((id) => HashMap.get(values, id)),
    Array.getSomes,
  );

const appendIndex = <K, A>(
  index: HashMap.HashMap<K, Chunk.Chunk<A>>,
  key: K,
  value: A,
): HashMap.HashMap<K, Chunk.Chunk<A>> => {
  const current = HashMap.get(index, key).pipe(Option.getOrElse(() => Chunk.empty<A>()));
  return HashMap.set(index, key, Chunk.append(current, value));
};

const projectKey = (projectId: ProjectId, slug: string): string => `${projectId}|${slug}`;

const environmentKey = (appId: AppId, name: string): string => `${appId}|${name}`;

const appUsageKey = (appId: AppId, period: UsagePeriod): string => `${appId}|${period}`;

const environmentUsageKey = (
  appId: AppId,
  environmentId: EnvironmentId,
  period: UsagePeriod,
): string => `${appId}|${environmentId}|${period}`;

const nameKey = (projectId: ProjectId, name: string): string => `${projectId}|${name}`;

const usageRecordPeriodKey = (appId: AppId, period: UsagePeriod): string => `${appId}|${period}`;

const usageRecordEnvironmentKey = (
  appId: AppId,
  period: UsagePeriod,
  environmentId: EnvironmentId,
): string => `${appId}|${period}|${environmentId}`;

const memoryStore = Effect.fnUntraced(function* (): Effect.fn.Return<CloudStore["Service"]> {
  const ref = yield* Ref.make<MemoryState>(emptyState());

  const change = <A>(
    update: (state: MemoryState) => readonly [Result.Result<A, StoreError>, MemoryState],
  ): Effect.Effect<A, StoreError> =>
    Ref.modify(ref, update).pipe(Effect.flatMap(Effect.fromResult));

  const reject = (
    state: MemoryState,
    failure: StoreRuleFailure,
  ): readonly [Result.Result<never, StoreError>, MemoryState] => [
    Result.fail(storeRuleError(failure)),
    state,
  ];

  const createProject = Effect.fnUntraced(function* (
    input: CreateProjectInput,
  ): Effect.fn.Return<Project, StoreError> {
    const now = nowMillis();
    const id = newProjectId();
    return yield* change((state) => {
      const admission = admitProject({
        slug: input.slug,
        slugOwner: HashMap.get(state.projectsBySlug, input.slug),
      });
      if (Result.isFailure(admission)) return reject(state, admission.failure);

      const project: Project = {
        id,
        name: input.name,
        slug: input.slug,
        plan: input.plan ?? "free",
        createdAt: now,
        updatedAt: now,
      };
      return [
        Result.succeed(project),
        {
          ...state,
          projects: HashMap.set(state.projects, id, project),
          projectsBySlug: HashMap.set(state.projectsBySlug, input.slug, id),
        },
      ];
    });
  });

  const getProject = Effect.fnUntraced(function* (
    id: ProjectId,
  ): Effect.fn.Return<Project, StoreError> {
    const state = yield* Ref.get(ref);
    const project = HashMap.get(state.projects, id);
    if (Option.isNone(project)) {
      return yield* cloudNotFound("project", id);
    }
    return project.value;
  });

  const updatePlan = Effect.fnUntraced(function* (
    projectId: ProjectId,
    plan: PlanId,
  ): Effect.fn.Return<Project, StoreError> {
    const now = nowMillis();
    return yield* change((state) => {
      const project = HashMap.get(state.projects, projectId);
      if (Option.isNone(project)) {
        return [Result.fail(cloudNotFound("project", projectId)), state];
      }
      const updated: Project = { ...project.value, plan, updatedAt: now };
      return [
        Result.succeed(updated),
        {
          ...state,
          projects: HashMap.set(state.projects, projectId, updated),
        },
      ];
    });
  });

  const createApp = Effect.fnUntraced(function* (
    input: CreateAppInput,
  ): Effect.fn.Return<App, StoreError> {
    const now = nowMillis();
    const id = newAppId();
    return yield* change((state) => {
      const key = projectKey(input.projectId, input.slug);
      const admission = admitApp({
        projectId: input.projectId,
        projectExists: HashMap.has(state.projects, input.projectId),
        slug: input.slug,
        slugOwner: HashMap.get(state.appSlugs, key),
      });
      if (Result.isFailure(admission)) return reject(state, admission.failure);

      const app: App = {
        id,
        projectId: input.projectId,
        name: input.name,
        slug: input.slug,
        createdAt: now,
      };
      return [
        Result.succeed(app),
        {
          ...state,
          apps: HashMap.set(state.apps, id, app),
          appIdsByProject: appendIndex(state.appIdsByProject, input.projectId, id),
          appSlugs: HashMap.set(state.appSlugs, key, id),
        },
      ];
    });
  });

  const getApp = Effect.fnUntraced(function* (id: AppId): Effect.fn.Return<App, StoreError> {
    const state = yield* Ref.get(ref);
    const app = HashMap.get(state.apps, id);
    if (Option.isNone(app)) {
      return yield* cloudNotFound("app", id);
    }
    return app.value;
  });

  const listApps = Effect.fnUntraced(function* (
    projectId: ProjectId,
  ): Effect.fn.Return<ReadonlyArray<App>, StoreError> {
    const state = yield* Ref.get(ref);
    const ids = HashMap.get(state.appIdsByProject, projectId).pipe(
      Option.getOrElse(() => Chunk.empty<AppId>()),
    );
    return collect(ids, state.apps);
  });

  const createEnvironment = Effect.fnUntraced(function* (
    input: CreateEnvironmentInput,
  ): Effect.fn.Return<Environment, StoreError> {
    const now = nowMillis();
    const id = newEnvironmentId();
    return yield* change((state) => {
      const key = environmentKey(input.appId, input.name);
      const admission = admitEnvironment({
        appId: input.appId,
        appExists: HashMap.has(state.apps, input.appId),
        name: input.name,
        nameOwner: HashMap.get(state.environmentNames, key),
      });
      if (Result.isFailure(admission)) return reject(state, admission.failure);

      const environment: Environment = {
        id,
        appId: input.appId,
        name: input.name,
        createdAt: now,
      };
      return [
        Result.succeed(environment),
        {
          ...state,
          environments: HashMap.set(state.environments, id, environment),
          environmentIdsByApp: appendIndex(state.environmentIdsByApp, input.appId, id),
          environmentNames: HashMap.set(state.environmentNames, key, id),
        },
      ];
    });
  });

  const getEnvironment = Effect.fnUntraced(function* (
    id: EnvironmentId,
  ): Effect.fn.Return<Environment, StoreError> {
    const state = yield* Ref.get(ref);
    const environment = HashMap.get(state.environments, id);
    if (Option.isNone(environment)) {
      return yield* cloudNotFound("environment", id);
    }
    return environment.value;
  });

  const listEnvironments = Effect.fnUntraced(function* (
    appId: AppId,
  ): Effect.fn.Return<ReadonlyArray<Environment>, StoreError> {
    const state = yield* Ref.get(ref);
    const ids = HashMap.get(state.environmentIdsByApp, appId).pipe(
      Option.getOrElse(() => Chunk.empty<EnvironmentId>()),
    );
    return collect(ids, state.environments);
  });

  const deploy = Effect.fnUntraced(function* (
    input: DeployInput,
  ): Effect.fn.Return<Deployment, StoreError> {
    const now = nowMillis();
    const id = newDeploymentId();
    return yield* change((state) => {
      const environment = HashMap.get(state.environments, input.environmentId);
      const previousId = Option.isSome(environment)
        ? environment.value.currentDeploymentId
        : undefined;
      const previous =
        previousId === undefined
          ? Option.none<Deployment>()
          : HashMap.get(state.deployments, previousId);
      const plan = planDeploy({
        environmentId: input.environmentId,
        environmentAppId: Option.map(environment, (row) => row.appId),
        previous,
      });
      if (Result.isFailure(plan)) return reject(state, plan.failure);

      const previousDeploymentId = plan.success.previousDeploymentId;
      const deployment: Deployment = {
        id,
        appId: plan.success.appId,
        environmentId: input.environmentId,
        version: input.version,
        manifest: input.manifest,
        status: "active",
        createdAt: now,
        ...(previousDeploymentId === undefined ? {} : { previousDeploymentId }),
      };
      const deployments =
        previousDeploymentId === undefined || Option.isNone(previous)
          ? state.deployments
          : HashMap.set(state.deployments, previous.value.id, {
              ...previous.value,
              status: "superseded",
            } satisfies Deployment);
      return [
        Result.succeed(deployment),
        {
          ...state,
          environments: HashMap.modifyAt(
            state.environments,
            input.environmentId,
            Option.map((row: Environment) => ({ ...row, currentDeploymentId: id })),
          ),
          deployments: HashMap.set(deployments, id, deployment),
          deploymentOrder: appendIndex(state.deploymentOrder, input.environmentId, id),
        },
      ];
    });
  });

  const rollback = Effect.fnUntraced(function* (
    input: RollbackInput,
  ): Effect.fn.Return<Deployment, StoreError> {
    return yield* change((state) => {
      const environment = HashMap.get(state.environments, input.environmentId);
      const currentId = Option.isSome(environment)
        ? environment.value.currentDeploymentId
        : undefined;
      const current =
        currentId === undefined
          ? Option.none<Deployment>()
          : HashMap.get(state.deployments, currentId);
      const plan = planRollback({
        environmentId: input.environmentId,
        environmentExists: Option.isSome(environment),
        ...(currentId === undefined ? {} : { currentDeploymentId: currentId }),
        current,
        ...(input.deploymentId === undefined ? {} : { requestedDeploymentId: input.deploymentId }),
      });
      if (Result.isFailure(plan)) return reject(state, plan.failure);

      const target = HashMap.get(state.deployments, plan.success.targetId);
      const admission = admitRollback({ plan: plan.success, target });
      if (Result.isFailure(admission)) return reject(state, admission.failure);

      const active: Deployment = { ...admission.success, status: "active" };
      return [
        Result.succeed(active),
        {
          ...state,
          environments: HashMap.modifyAt(
            state.environments,
            input.environmentId,
            Option.map((row: Environment) => ({
              ...row,
              currentDeploymentId: active.id,
            })),
          ),
          deployments: HashMap.set(
            HashMap.set(state.deployments, plan.success.current.id, {
              ...plan.success.current,
              status: "rolledBack",
            } satisfies Deployment),
            active.id,
            active,
          ),
        },
      ];
    });
  });

  const getDeployment = Effect.fnUntraced(function* (
    id: DeploymentId,
  ): Effect.fn.Return<Deployment, StoreError> {
    const state = yield* Ref.get(ref);
    const deployment = HashMap.get(state.deployments, id);
    if (Option.isNone(deployment)) {
      return yield* cloudNotFound("deployment", id);
    }
    return deployment.value;
  });

  const listDeployments = Effect.fnUntraced(function* (
    input: ListDeploymentsInput,
  ): Effect.fn.Return<ReadonlyArray<Deployment>, StoreError> {
    const state = yield* Ref.get(ref);
    const ids = HashMap.get(state.deploymentOrder, input.environmentId).pipe(
      Option.getOrElse(() => Chunk.empty<DeploymentId>()),
    );
    const newestFirst = Chunk.take(Chunk.reverse(ids), deploymentLimit(input.limit));
    return collect(newestFirst, state.deployments);
  });

  const addDomain = Effect.fnUntraced(function* (
    input: CreateDomainInput,
  ): Effect.fn.Return<Domain, StoreError> {
    const now = nowMillis();
    const id = newDomainId();
    return yield* change((state) => {
      const key = input.hostname;
      const admission = admitDomain({
        environmentId: input.environmentId,
        environmentExists: HashMap.has(state.environments, input.environmentId),
        hostname: input.hostname,
        hostnameOwner: Option.map(HashMap.get(state.domains, key), (domain) => domain.id),
      });
      if (Result.isFailure(admission)) return reject(state, admission.failure);

      const domain: Domain = {
        id,
        environmentId: input.environmentId,
        hostname: input.hostname,
        status: "pending",
        createdAt: now,
      };
      return [
        Result.succeed(domain),
        {
          ...state,
          domains: HashMap.set(state.domains, key, domain),
          domainIdsByEnvironment: appendIndex(
            state.domainIdsByEnvironment,
            input.environmentId,
            key,
          ),
        },
      ];
    });
  });

  const listDomains = Effect.fnUntraced(function* (
    environmentId: EnvironmentId,
  ): Effect.fn.Return<ReadonlyArray<Domain>, StoreError> {
    const state = yield* Ref.get(ref);
    const keys = HashMap.get(state.domainIdsByEnvironment, environmentId).pipe(
      Option.getOrElse(() => Chunk.empty<string>()),
    );
    return collect(keys, state.domains);
  });

  const addSecretRef = Effect.fnUntraced(function* (
    input: CreateSecretRefInput,
  ): Effect.fn.Return<SecretRef, StoreError> {
    const now = nowMillis();
    const id = newSecretRefId();
    return yield* change((state) => {
      const environment =
        input.environmentId === undefined
          ? Option.none<Environment>()
          : HashMap.get(state.environments, input.environmentId);
      const environmentProject = Option.flatMap(environment, (row) =>
        Option.map(HashMap.get(state.apps, row.appId), (app) => app.projectId),
      );
      const key = nameKey(input.projectId, input.name);
      const admission = admitSecret({
        projectId: input.projectId,
        projectExists: HashMap.has(state.projects, input.projectId),
        ...(input.environmentId === undefined ? {} : { environmentId: input.environmentId }),
        environmentExists: Option.isSome(environment),
        environmentProject,
        name: input.name,
        nameOwner: HashMap.get(state.secretsByName, key),
      });
      if (Result.isFailure(admission)) return reject(state, admission.failure);

      const secret: SecretRef = {
        id,
        projectId: input.projectId,
        name: input.name,
        provider: input.provider,
        locator: input.locator,
        createdAt: now,
        ...(input.environmentId === undefined ? {} : { environmentId: input.environmentId }),
      };
      return [
        Result.succeed(secret),
        {
          ...state,
          secrets: HashMap.set(state.secrets, id, secret),
          secretIdsByProject: appendIndex(state.secretIdsByProject, input.projectId, id),
          secretsByName: HashMap.set(state.secretsByName, key, id),
        },
      ];
    });
  });

  const listSecretRefs = Effect.fnUntraced(function* (
    projectId: ProjectId,
  ): Effect.fn.Return<ReadonlyArray<SecretRef>, StoreError> {
    const state = yield* Ref.get(ref);
    const ids = HashMap.get(state.secretIdsByProject, projectId).pipe(
      Option.getOrElse(() => Chunk.empty<string>()),
    );
    return collect(ids, state.secrets);
  });

  const recordUsage = Effect.fnUntraced(function* (
    input: RecordUsageInput,
  ): Effect.fn.Return<UsageTotals, StoreError> {
    const now = nowMillis();
    const period = input.period ?? currentUsagePeriod();
    return yield* change((state) => {
      const environment =
        input.environmentId === undefined
          ? Option.none<Environment>()
          : HashMap.get(state.environments, input.environmentId);
      const admission = admitUsageScope({
        appId: input.appId,
        appExists: HashMap.has(state.apps, input.appId),
        ...(input.environmentId === undefined ? {} : { environmentId: input.environmentId }),
        environmentExists: Option.isSome(environment),
        environmentApp: Option.map(environment, (row) => row.appId),
      });
      if (Result.isFailure(admission)) return reject(state, admission.failure);

      const appTotal = addUsage(
        HashMap.get(state.usage, appUsageKey(input.appId, period)).pipe(
          Option.getOrElse(() => emptyUsageTotals(input.appId, period)),
        ),
        input.metric,
        input.quantity,
        now,
      );
      const usage = HashMap.set(state.usage, appUsageKey(input.appId, period), appTotal);
      const record = {
        id: newUsageRecordId(),
        appId: input.appId,
        metric: input.metric,
        quantity: input.quantity,
        period,
        recordedAt: now,
        ...(input.environmentId === undefined ? {} : { environmentId: input.environmentId }),
      } satisfies UsageRecord;
      const usageRecords = HashMap.set(state.usageRecords, record.id, record);
      const usageRecordIdsByAppPeriod = appendIndex(
        state.usageRecordIdsByAppPeriod,
        usageRecordPeriodKey(input.appId, period),
        record.id,
      );
      const usageRecordIdsByAppPeriodEnvironment =
        input.environmentId === undefined
          ? state.usageRecordIdsByAppPeriodEnvironment
          : appendIndex(
              state.usageRecordIdsByAppPeriodEnvironment,
              usageRecordEnvironmentKey(input.appId, period, input.environmentId),
              record.id,
            );
      if (input.environmentId === undefined) {
        return [
          Result.succeed(appTotal),
          {
            ...state,
            usage,
            usageRecords,
            usageRecordIdsByAppPeriod,
            usageRecordIdsByAppPeriodEnvironment,
          },
        ];
      }
      const environmentTotal = addUsage(
        HashMap.get(
          state.usage,
          environmentUsageKey(input.appId, input.environmentId, period),
        ).pipe(Option.getOrElse(() => emptyUsageTotals(input.appId, period, input.environmentId))),
        input.metric,
        input.quantity,
        now,
      );
      return [
        Result.succeed(appTotal),
        {
          ...state,
          usage: HashMap.set(
            usage,
            environmentUsageKey(input.appId, input.environmentId, period),
            environmentTotal,
          ),
          usageRecords,
          usageRecordIdsByAppPeriod,
          usageRecordIdsByAppPeriodEnvironment,
        },
      ];
    });
  });

  const usageTotals = Effect.fnUntraced(function* (
    query: UsageTotalsQuery,
  ): Effect.fn.Return<UsageTotals, StoreError> {
    const state = yield* Ref.get(ref);
    const environment =
      query.environmentId === undefined
        ? Option.none<Environment>()
        : HashMap.get(state.environments, query.environmentId);
    const admission = admitUsageScope({
      appId: query.appId,
      appExists: HashMap.has(state.apps, query.appId),
      ...(query.environmentId === undefined ? {} : { environmentId: query.environmentId }),
      environmentExists: Option.isSome(environment),
      environmentApp: Option.map(environment, (row) => row.appId),
    });
    if (Result.isFailure(admission)) return yield* storeRuleError(admission.failure);
    const key =
      query.environmentId === undefined
        ? appUsageKey(query.appId, query.period)
        : environmentUsageKey(query.appId, query.environmentId, query.period);
    return HashMap.get(state.usage, key).pipe(
      Option.getOrElse(() => emptyUsageTotals(query.appId, query.period, query.environmentId)),
    );
  });

  const listUsageRecords = Effect.fnUntraced(function* (
    query: UsageRecordsQuery,
  ): Effect.fn.Return<ReadonlyArray<UsageRecord>, StoreError> {
    const state = yield* Ref.get(ref);
    const environment =
      query.environmentId === undefined
        ? Option.none<Environment>()
        : HashMap.get(state.environments, query.environmentId);
    const admission = admitUsageScope({
      appId: query.appId,
      appExists: HashMap.has(state.apps, query.appId),
      ...(query.environmentId === undefined ? {} : { environmentId: query.environmentId }),
      environmentExists: Option.isSome(environment),
      environmentApp: Option.map(environment, (row) => row.appId),
    });
    if (Result.isFailure(admission)) return yield* storeRuleError(admission.failure);
    const ids =
      query.environmentId === undefined
        ? HashMap.get(
            state.usageRecordIdsByAppPeriod,
            usageRecordPeriodKey(query.appId, query.period),
          ).pipe(Option.getOrElse(() => Chunk.empty<UsageRecordId>()))
        : HashMap.get(
            state.usageRecordIdsByAppPeriodEnvironment,
            usageRecordEnvironmentKey(query.appId, query.period, query.environmentId),
          ).pipe(Option.getOrElse(() => Chunk.empty<UsageRecordId>()));
    const newestFirst = Chunk.take(Chunk.reverse(ids), usageRecordLimit(query.limit));
    return collect(newestFirst, state.usageRecords);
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

/** An in-memory store scoped to the layer. Useful for tests and one process. */
export const layer = Layer.effect(CloudStore, memoryStore());

export const make = memoryStore;
