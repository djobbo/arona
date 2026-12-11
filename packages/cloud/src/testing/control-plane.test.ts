import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import {
  ControlPlane,
  controlPlaneLayer,
  DeploymentManifest,
  MemoryStore,
  Slug,
  type Deployment,
} from "../index";

const TestLayer = controlPlaneLayer.pipe(Layer.provide(MemoryStore.layer));

const manifest = (label: string): DeploymentManifest => ({
  runtime: "worker",
  entrypoint: "dist/index.js",
  build: `build-${label}`,
  platform: "discord",
  variables: { ARONA_ENV: label },
  secrets: ["discord-bot-token"],
});

const setup = (plane: ControlPlane["Service"]) =>
  Effect.gen(function* () {
    const project = yield* plane.createProject({
      name: "Acme",
      slug: Slug.make("acme"),
    });
    const app = yield* plane.createApp({
      projectId: project.id,
      name: "Assistant",
      slug: Slug.make("assistant"),
    });
    const production = yield* plane.createEnvironment({
      appId: app.id,
      name: "production",
    });
    const staging = yield* plane.createEnvironment({
      appId: app.id,
      name: "staging",
    });
    return { project, app, production, staging };
  });

describe("control plane deployments", () => {
  it.effect("deploys a manifest and supersedes the previous version", () =>
    Effect.gen(function* () {
      const plane = yield* ControlPlane;
      const { production } = yield* setup(plane);

      const first = yield* plane.deploy({
        environmentId: production.id,
        version: "1.0.0",
        manifest: manifest("one"),
      });
      const second = yield* plane.deploy({
        environmentId: production.id,
        version: "1.1.0",
        manifest: manifest("two"),
      });

      assert.strictEqual(second.status, "active");
      assert.strictEqual(second.previousDeploymentId, first.id);

      const deployments = yield* plane.listDeployments({
        environmentId: production.id,
      });
      assert.deepStrictEqual(
        deployments.map((deployment: Deployment) => deployment.id),
        [second.id, first.id],
      );
      assert.deepStrictEqual(
        deployments.map((deployment: Deployment) => deployment.status),
        ["active", "superseded"],
      );

      const afterRollback = yield* plane.rollback({
        environmentId: production.id,
      });
      assert.strictEqual(afterRollback.id, first.id);
      assert.strictEqual(afterRollback.status, "active");

      const all = yield* plane.listDeployments({
        environmentId: production.id,
      });
      assert.deepStrictEqual(
        all.map((deployment: Deployment) => deployment.status),
        ["rolledBack", "active"],
      );
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("keeps deployments and usage isolated by environment", () =>
    Effect.gen(function* () {
      const plane = yield* ControlPlane;
      const { app, production, staging } = yield* setup(plane);

      const productionDeployment = yield* plane.deploy({
        environmentId: production.id,
        version: "1.0.0",
        manifest: manifest("production"),
      });
      yield* plane.deploy({
        environmentId: staging.id,
        version: "2.0.0",
        manifest: manifest("staging"),
      });

      const productionList = yield* plane.listDeployments({
        environmentId: production.id,
      });
      assert.deepStrictEqual(
        productionList.map((deployment: Deployment) => deployment.version),
        ["1.0.0"],
      );

      const stagingList = yield* plane.listDeployments({
        environmentId: staging.id,
      });
      assert.deepStrictEqual(
        stagingList.map((deployment: Deployment) => deployment.version),
        ["2.0.0"],
      );

      yield* plane.recordUsage({
        appId: app.id,
        environmentId: production.id,
        metric: "interactions",
        quantity: 7,
      });

      const productionUsage = yield* plane.usageTotals({
        appId: app.id,
        environmentId: production.id,
      });
      const stagingUsage = yield* plane.usageTotals({
        appId: app.id,
        environmentId: staging.id,
      });
      assert.strictEqual(productionUsage.interactions, 7);
      assert.strictEqual(stagingUsage.interactions, 0);

      const crossEnvironment = yield* plane
        .rollback({
          environmentId: production.id,
          deploymentId: productionDeployment.id,
        })
        .pipe(Effect.flip);
      assert.strictEqual(crossEnvironment._tag, "CloudConflict");
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("rejects a rollback to a deployment from another environment", () =>
    Effect.gen(function* () {
      const plane = yield* ControlPlane;
      const { production, staging } = yield* setup(plane);

      const stagingDeployment = yield* plane.deploy({
        environmentId: staging.id,
        version: "9.9.9",
        manifest: manifest("staging"),
      });
      yield* plane.deploy({
        environmentId: production.id,
        version: "1.0.0",
        manifest: manifest("production"),
      });

      const error = yield* plane
        .rollback({
          environmentId: production.id,
          deploymentId: stagingDeployment.id,
        })
        .pipe(Effect.flip);

      assert.strictEqual(error._tag, "CloudConflict");
      assert.include(error.message, "own environment");
    }).pipe(Effect.provide(TestLayer)),
  );
});
