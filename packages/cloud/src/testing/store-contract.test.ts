import { assert, describe, it } from "@effect/vitest";
import { Context, Effect, Layer, Scope } from "effect";
import { SqliteClient } from "@effect/sql-sqlite-node";
import {
  AppId,
  CloudConflict,
  CloudNotFound,
  CloudStore,
  MemoryStore,
  SqlStore,
  DeploymentId,
  DeploymentManifest,
  EnvironmentId,
  Hostname,
  MAX_DEPLOYMENT_LIMIT,
  MAX_USAGE_RECORD_LIMIT,
  ProjectId,
  Slug,
  UsagePeriod,
  type App,
  type Environment,
  type Project,
  type StoreError,
} from "../index";
import { deploymentLimit, usageRecordLimit } from "../limits";

/**
 * Builds a fresh store and keeps its resources open for the calling scope.
 *
 * The layer is closed after the test body, so each call starts from empty
 * state.
 */
export type OpenStore = () => Effect.Effect<CloudStore["Service"], StoreError, Scope.Scope>;

const manifest = (label: string): DeploymentManifest => ({
  runtime: "worker",
  entrypoint: "dist/index.js",
  build: `build-${label}`,
  platform: "discord",
  variables: {},
  secrets: [],
});

const seed = (
  store: CloudStore["Service"],
): Effect.Effect<
  { project: Project; app: App; production: Environment; staging: Environment },
  StoreError
> =>
  Effect.gen(function* () {
    const project = yield* store.createProject({
      name: "Acme",
      slug: Slug.make("acme"),
    });
    const app = yield* store.createApp({
      projectId: project.id,
      name: "Assistant",
      slug: Slug.make("assistant"),
    });
    const production = yield* store.createEnvironment({
      appId: app.id,
      name: "production",
    });
    const staging = yield* store.createEnvironment({
      appId: app.id,
      name: "staging",
    });

    return { project, app, production, staging };
  });

const conflict = (error: StoreError): CloudConflict => {
  if (!(error instanceof CloudConflict)) {
    assert.fail(`expected CloudConflict, received ${error.name}`);
  }
  return error;
};

const notFound = (error: StoreError): CloudNotFound => {
  if (!(error instanceof CloudNotFound)) {
    assert.fail(`expected CloudNotFound, received ${error.name}`);
  }
  return error;
};

/**
 * The behaviour every cloud store must share.
 *
 * Each test opens a fresh store, seeds only what it needs, and asserts on the
 * rule outcome (tag plus identifying fields) rather than message prose.
 */
export const storeContract = (subject: string, open: OpenStore): void => {
  const test = <A, E>(
    name: string,
    body: (store: CloudStore["Service"]) => Effect.Effect<A, E>,
  ): void =>
    it.effect(name, () =>
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* open();
          return yield* body(store);
        }),
      ),
    );

  describe(subject, () => {
    test("rejects a duplicate project slug", (store) =>
      Effect.gen(function* () {
        yield* store.createProject({ name: "Acme", slug: Slug.make("acme") });

        const error = conflict(
          yield* store.createProject({ name: "Other", slug: Slug.make("acme") }).pipe(Effect.flip),
        );

        assert.strictEqual(error.entity, "project");
        assert.strictEqual(error.field, "slug");
        assert.strictEqual(error.value, "acme");
      }));

    test("scopes app slugs to their project", (store) =>
      Effect.gen(function* () {
        const project = yield* store.createProject({
          name: "Acme",
          slug: Slug.make("acme"),
        });
        const otherProject = yield* store.createProject({
          name: "Other",
          slug: Slug.make("other"),
        });
        yield* store.createApp({
          projectId: project.id,
          name: "Assistant",
          slug: Slug.make("assistant"),
        });

        const error = conflict(
          yield* store
            .createApp({
              projectId: project.id,
              name: "Duplicate",
              slug: Slug.make("assistant"),
            })
            .pipe(Effect.flip),
        );
        assert.strictEqual(error.entity, "app");
        assert.strictEqual(error.field, "slug");
        assert.strictEqual(error.value, "assistant");

        yield* store.createApp({
          projectId: otherProject.id,
          name: "Assistant",
          slug: Slug.make("assistant"),
        });

        const missing = notFound(
          yield* store
            .createApp({
              projectId: ProjectId.make("prj_00000000-0000-0000-0000-000000000000"),
              name: "Orphan",
              slug: Slug.make("orphan"),
            })
            .pipe(Effect.flip),
        );
        assert.strictEqual(missing.entity, "project");
        assert.strictEqual(missing.id, "prj_00000000-0000-0000-0000-000000000000");
      }));

    test("scopes environment names to their app", (store) =>
      Effect.gen(function* () {
        const { app, project } = yield* seed(store);
        const otherApp = yield* store.createApp({
          projectId: project.id,
          name: "Other Assistant",
          slug: Slug.make("other-assistant"),
        });

        const error = conflict(
          yield* store.createEnvironment({ appId: app.id, name: "staging" }).pipe(Effect.flip),
        );
        assert.strictEqual(error.entity, "environment");
        assert.strictEqual(error.field, "name");
        assert.strictEqual(error.value, "staging");

        yield* store.createEnvironment({ appId: otherApp.id, name: "staging" });

        const missing = notFound(
          yield* store
            .createEnvironment({
              appId: AppId.make("app_00000000-0000-0000-0000-000000000000"),
              name: "orphan",
            })
            .pipe(Effect.flip),
        );
        assert.strictEqual(missing.entity, "app");
        assert.strictEqual(missing.id, "app_00000000-0000-0000-0000-000000000000");
      }));

    test("supersedes the previous active deployment", (store) =>
      Effect.gen(function* () {
        const { production } = yield* seed(store);

        const first = yield* store.deploy({
          environmentId: production.id,
          version: "1.0.0",
          manifest: manifest("one"),
        });
        const second = yield* store.deploy({
          environmentId: production.id,
          version: "1.1.0",
          manifest: manifest("two"),
        });

        assert.strictEqual(second.status, "active");
        assert.strictEqual(second.previousDeploymentId, first.id);

        const deployments = yield* store.listDeployments({
          environmentId: production.id,
        });
        assert.deepStrictEqual(
          deployments.map((deployment) => deployment.status),
          ["active", "superseded"],
        );
        assert.strictEqual(deployments[1]?.id, first.id);

        const missing = notFound(
          yield* store
            .deploy({
              environmentId: EnvironmentId.make("env_00000000-0000-0000-0000-000000000000"),
              version: "1.0.0",
              manifest: manifest("missing"),
            })
            .pipe(Effect.flip),
        );
        assert.strictEqual(missing.entity, "environment");
      }));

    test("rolls back to the previous deployment", (store) =>
      Effect.gen(function* () {
        const { production } = yield* seed(store);

        const first = yield* store.deploy({
          environmentId: production.id,
          version: "1.0.0",
          manifest: manifest("one"),
        });
        const second = yield* store.deploy({
          environmentId: production.id,
          version: "1.1.0",
          manifest: manifest("two"),
        });

        const restored = yield* store.rollback({ environmentId: production.id });
        assert.strictEqual(restored.id, first.id);
        assert.strictEqual(restored.status, "active");

        const deployments = yield* store.listDeployments({
          environmentId: production.id,
        });
        assert.deepStrictEqual(
          deployments.map((deployment) => deployment.id),
          [second.id, first.id],
        );
        assert.deepStrictEqual(
          deployments.map((deployment) => deployment.status),
          ["rolledBack", "active"],
        );
        const superseded = yield* store.getDeployment(second.id);
        assert.strictEqual(superseded.status, "rolledBack");
      }));

    test("rejects a rollback without an active or previous deployment", (store) =>
      Effect.gen(function* () {
        const { production } = yield* seed(store);

        const missingCurrent = conflict(
          yield* store.rollback({ environmentId: production.id }).pipe(Effect.flip),
        );
        assert.strictEqual(missingCurrent.entity, "deployment");
        assert.strictEqual(missingCurrent.field, "current");
        assert.strictEqual(missingCurrent.value, production.id);

        const only = yield* store.deploy({
          environmentId: production.id,
          version: "1.0.0",
          manifest: manifest("only"),
        });

        const missingPrevious = conflict(
          yield* store.rollback({ environmentId: production.id }).pipe(Effect.flip),
        );
        assert.strictEqual(missingPrevious.entity, "deployment");
        assert.strictEqual(missingPrevious.field, "previous");
        assert.strictEqual(missingPrevious.value, only.id);

        const missingTarget = notFound(
          yield* store
            .rollback({
              environmentId: production.id,
              deploymentId: DeploymentId.make("dep_00000000-0000-0000-0000-000000000000"),
            })
            .pipe(Effect.flip),
        );
        assert.strictEqual(missingTarget.entity, "deployment");
        assert.strictEqual(missingTarget.id, "dep_00000000-0000-0000-0000-000000000000");

        const missingEnvironment = notFound(
          yield* store
            .rollback({
              environmentId: EnvironmentId.make("env_00000000-0000-0000-0000-000000000000"),
            })
            .pipe(Effect.flip),
        );
        assert.strictEqual(missingEnvironment.entity, "environment");
        assert.strictEqual(missingEnvironment.id, "env_00000000-0000-0000-0000-000000000000");
      }));

    test("rejects cross-environment and already-active rollbacks", (store) =>
      Effect.gen(function* () {
        const { production, staging } = yield* seed(store);

        const stagingDeployment = yield* store.deploy({
          environmentId: staging.id,
          version: "9.9.9",
          manifest: manifest("staging"),
        });
        yield* store.deploy({
          environmentId: production.id,
          version: "1.0.0",
          manifest: manifest("one"),
        });
        const active = yield* store.deploy({
          environmentId: production.id,
          version: "1.1.0",
          manifest: manifest("two"),
        });

        const crossEnvironment = conflict(
          yield* store
            .rollback({
              environmentId: production.id,
              deploymentId: stagingDeployment.id,
            })
            .pipe(Effect.flip),
        );
        assert.strictEqual(crossEnvironment.entity, "deployment");
        assert.strictEqual(crossEnvironment.field, "environmentId");
        assert.strictEqual(crossEnvironment.value, stagingDeployment.id);

        const alreadyActive = conflict(
          yield* store
            .rollback({
              environmentId: production.id,
              deploymentId: active.id,
            })
            .pipe(Effect.flip),
        );
        assert.strictEqual(alreadyActive.entity, "deployment");
        assert.strictEqual(alreadyActive.field, "deploymentId");
        assert.strictEqual(alreadyActive.value, active.id);
      }));

    test("reserves a hostname across every environment", (store) =>
      Effect.gen(function* () {
        const { production, staging } = yield* seed(store);
        const hostname = Hostname.make("assistant.example.com");

        yield* store.addDomain({ environmentId: production.id, hostname });

        const error = conflict(
          yield* store.addDomain({ environmentId: staging.id, hostname }).pipe(Effect.flip),
        );
        assert.strictEqual(error.entity, "domain");
        assert.strictEqual(error.field, "hostname");
        assert.strictEqual(error.value, hostname);

        const missing = notFound(
          yield* store
            .addDomain({
              environmentId: EnvironmentId.make("env_00000000-0000-0000-0000-000000000000"),
              hostname: Hostname.make("orphan.example.com"),
            })
            .pipe(Effect.flip),
        );
        assert.strictEqual(missing.entity, "environment");
      }));

    test("checks secret ownership and name scope", (store) =>
      Effect.gen(function* () {
        const { project } = yield* seed(store);
        const otherProject = yield* store.createProject({
          name: "Other",
          slug: Slug.make("other"),
        });
        const otherApp = yield* store.createApp({
          projectId: otherProject.id,
          name: "Other Assistant",
          slug: Slug.make("assistant"),
        });
        const otherEnvironment = yield* store.createEnvironment({
          appId: otherApp.id,
          name: "production",
        });

        const foreignEnvironment = conflict(
          yield* store
            .addSecretRef({
              projectId: project.id,
              environmentId: otherEnvironment.id,
              name: "discord-bot-token",
              provider: "vault",
              locator: "vault://acme/discord-bot-token",
            })
            .pipe(Effect.flip),
        );
        assert.strictEqual(foreignEnvironment.entity, "secret");
        assert.strictEqual(foreignEnvironment.field, "environmentId");
        assert.strictEqual(foreignEnvironment.value, otherEnvironment.id);

        const missingEnvironment = notFound(
          yield* store
            .addSecretRef({
              projectId: project.id,
              environmentId: EnvironmentId.make("env_00000000-0000-0000-0000-000000000000"),
              name: "orphan-token",
              provider: "env",
              locator: "env:ORPHAN_TOKEN",
            })
            .pipe(Effect.flip),
        );
        assert.strictEqual(missingEnvironment.entity, "environment");
        assert.strictEqual(missingEnvironment.id, "env_00000000-0000-0000-0000-000000000000");

        yield* store.addSecretRef({
          projectId: project.id,
          name: "shared-token",
          provider: "vault",
          locator: "vault://acme/shared-token",
        });

        const duplicate = conflict(
          yield* store
            .addSecretRef({
              projectId: project.id,
              name: "shared-token",
              provider: "vault",
              locator: "vault://acme/shared-token",
            })
            .pipe(Effect.flip),
        );
        assert.strictEqual(duplicate.entity, "secret");
        assert.strictEqual(duplicate.field, "name");
        assert.strictEqual(duplicate.value, "shared-token");

        yield* store.addSecretRef({
          projectId: otherProject.id,
          name: "shared-token",
          provider: "vault",
          locator: "vault://other/shared-token",
        });
      }));

    test("keeps usage isolated by environment", (store) =>
      Effect.gen(function* () {
        const { app, production, staging } = yield* seed(store);
        const period = UsagePeriod.make("2026-12");

        yield* store.recordUsage({
          appId: app.id,
          environmentId: production.id,
          metric: "traces",
          quantity: 11,
          period,
        });

        const appTotals = yield* store.usageTotals({ appId: app.id, period });
        const productionTotals = yield* store.usageTotals({
          appId: app.id,
          environmentId: production.id,
          period,
        });
        const stagingTotals = yield* store.usageTotals({
          appId: app.id,
          environmentId: staging.id,
          period,
        });
        assert.strictEqual(appTotals.traces, 11);
        assert.strictEqual(productionTotals.traces, 11);
        assert.strictEqual(stagingTotals.traces, 0);

        const appRecords = yield* store.listUsageRecords({ appId: app.id, period });
        const stagingRecords = yield* store.listUsageRecords({
          appId: app.id,
          environmentId: staging.id,
          period,
        });
        assert.strictEqual(appRecords.length, 1);
        assert.strictEqual(appRecords[0]?.environmentId, production.id);
        assert.strictEqual(stagingRecords.length, 0);
      }));

    test("checks usage scope and environment ownership", (store) =>
      Effect.gen(function* () {
        const { app, project } = yield* seed(store);
        const otherApp = yield* store.createApp({
          projectId: project.id,
          name: "Other Assistant",
          slug: Slug.make("other-assistant"),
        });
        const otherEnvironment = yield* store.createEnvironment({
          appId: otherApp.id,
          name: "production",
        });
        const period = UsagePeriod.make("2026-12");

        const foreignEnvironment = conflict(
          yield* store
            .recordUsage({
              appId: app.id,
              environmentId: otherEnvironment.id,
              metric: "interactions",
              quantity: 1,
              period,
            })
            .pipe(Effect.flip),
        );
        assert.strictEqual(foreignEnvironment.entity, "environment");
        assert.strictEqual(foreignEnvironment.field, "appId");
        assert.strictEqual(foreignEnvironment.value, otherEnvironment.id);

        const missingEnvironment = notFound(
          yield* store
            .recordUsage({
              appId: app.id,
              environmentId: EnvironmentId.make("env_00000000-0000-0000-0000-000000000000"),
              metric: "interactions",
              quantity: 1,
              period,
            })
            .pipe(Effect.flip),
        );
        assert.strictEqual(missingEnvironment.entity, "environment");
        assert.strictEqual(missingEnvironment.id, "env_00000000-0000-0000-0000-000000000000");

        const missingApp = notFound(
          yield* store
            .usageTotals({
              appId: AppId.make("app_00000000-0000-0000-0000-000000000000"),
              period,
            })
            .pipe(Effect.flip),
        );
        assert.strictEqual(missingApp.entity, "app");
        assert.strictEqual(missingApp.id, "app_00000000-0000-0000-0000-000000000000");
      }));

    test("clamps page limits", (store) =>
      Effect.gen(function* () {
        const { app, production } = yield* seed(store);
        const period = UsagePeriod.make("2026-12");

        for (const version of ["1.0.0", "2.0.0", "3.0.0"]) {
          yield* store.deploy({
            environmentId: production.id,
            version,
            manifest: manifest(version),
          });
        }

        const two = yield* store.listDeployments({
          environmentId: production.id,
          limit: 2,
        });
        assert.deepStrictEqual(
          two.map((deployment) => deployment.version),
          ["3.0.0", "2.0.0"],
        );

        const zero = yield* store.listDeployments({
          environmentId: production.id,
          limit: 0,
        });
        assert.deepStrictEqual(
          zero.map((deployment) => deployment.version),
          ["3.0.0"],
        );

        const truncated = yield* store.listDeployments({
          environmentId: production.id,
          limit: 1.9,
        });
        assert.deepStrictEqual(
          truncated.map((deployment) => deployment.version),
          ["3.0.0"],
        );

        for (const quantity of [1, 2, 3]) {
          yield* store.recordUsage({
            appId: app.id,
            metric: "interactions",
            quantity,
            period,
          });
        }

        const records = yield* store.listUsageRecords({
          appId: app.id,
          period,
          limit: 0,
        });
        assert.strictEqual(records.length, 1);

        assert.strictEqual(usageRecordLimit(10_000), MAX_USAGE_RECORD_LIMIT);
        assert.strictEqual(deploymentLimit(10_000), MAX_DEPLOYMENT_LIMIT);
      }));
  });
};

const SqlStoreLive = SqlStore.layer().pipe(
  Layer.provide(SqliteClient.layer({ filename: ":memory:" })),
  Layer.orDie,
);

storeContract("memory store", () => MemoryStore.make());

storeContract("SQL store", () =>
  Effect.gen(function* () {
    const context = yield* Layer.build(SqlStoreLive);
    return Context.get(context, CloudStore);
  }),
);
