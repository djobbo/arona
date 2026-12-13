import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import {
  ControlPlane,
  controlPlaneLayer,
  MemoryStore,
  projectControlPlane,
  Slug,
  type DeploymentManifest,
} from "../index";

const TestLayer = controlPlaneLayer.pipe(Layer.provide(MemoryStore.layer));

const manifest: DeploymentManifest = {
  runtime: "worker",
  entrypoint: "dist/index.js",
  build: "build-1",
  platform: "discord",
  variables: {},
  secrets: [],
};

describe("control plane projections", () => {
  it.effect("exposes only the operations of its slice", () =>
    Effect.gen(function* () {
      const controlPlane = yield* ControlPlane;
      const { projects, deployments, usage, secrets } = projectControlPlane(controlPlane);

      assert.deepStrictEqual(Object.keys(projects).sort(), [
        "addDomain",
        "createApp",
        "createEnvironment",
        "createProject",
        "getApp",
        "getEnvironment",
        "getProject",
        "listApps",
        "listDomains",
        "listEnvironments",
        "updatePlan",
      ]);
      assert.deepStrictEqual(Object.keys(deployments).sort(), [
        "deploy",
        "listDeployments",
        "rollback",
      ]);
      assert.deepStrictEqual(Object.keys(usage).sort(), [
        "checkPlanLimit",
        "invoicePreview",
        "recordUsage",
        "usageRecords",
        "usageTotals",
      ]);
      assert.deepStrictEqual(Object.keys(secrets).sort(), ["addSecretRef", "listSecretRefs"]);

      // @ts-expect-error - deployments stay in their own slice
      assert.isUndefined(projects.deploy);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("delegates every slice to the same control plane", () =>
    Effect.gen(function* () {
      const controlPlane = yield* ControlPlane;
      const { projects, deployments, usage, secrets } = projectControlPlane(controlPlane);

      const project = yield* projects.createProject({
        name: "Acme",
        slug: Slug.make("acme"),
      });
      const app = yield* projects.createApp({
        projectId: project.id,
        name: "Assistant",
        slug: Slug.make("assistant"),
      });
      const environment = yield* projects.createEnvironment({
        appId: app.id,
        name: "production",
      });

      const deployment = yield* deployments.deploy({
        environmentId: environment.id,
        version: "1.0.0",
        manifest,
      });
      assert.deepStrictEqual(
        (yield* controlPlane.listDeployments({ environmentId: environment.id })).map(
          (entry) => entry.id,
        ),
        [deployment.id],
      );
      assert.deepStrictEqual(
        (yield* deployments.listDeployments({ environmentId: environment.id })).map(
          (entry) => entry.id,
        ),
        [deployment.id],
      );

      yield* usage.recordUsage({ appId: app.id, metric: "interactions", quantity: 3 });
      const totals = yield* usage.usageTotals({ appId: app.id });
      assert.strictEqual(totals.interactions, 3);
      assert.strictEqual((yield* controlPlane.usageTotals({ appId: app.id })).interactions, 3);

      const secret = yield* secrets.addSecretRef({
        projectId: project.id,
        name: "bot-token",
        provider: "env",
        locator: "DISCORD_BOT_TOKEN",
      });
      assert.strictEqual(secret.locatorHint, "••••OKEN");
      assert.deepStrictEqual(
        (yield* secrets.listSecretRefs(project.id)).map((entry) => entry.name),
        ["bot-token"],
      );
    }).pipe(Effect.provide(TestLayer)),
  );
});
