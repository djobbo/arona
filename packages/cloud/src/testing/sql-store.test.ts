import { assert, describe, it } from "@effect/vitest";
import { SqliteClient } from "@effect/sql-sqlite-node";
import { Effect, Layer } from "effect";
import {
  ControlPlane,
  controlPlaneLayer,
  DeploymentManifest,
  Hostname,
  Slug,
  SqlStore,
  UsagePeriod,
  type Deployment,
} from "../index";

const manifest = (label: string): DeploymentManifest => ({
  runtime: "node",
  entrypoint: "dist/index.js",
  build: `build-${label}`,
  platform: "both",
  variables: {},
  secrets: [],
});

const SqlLive = SqliteClient.layer({ filename: ":memory:" });
const StoreLive = SqlStore.layer().pipe(Layer.provide(SqlLive));
const TestLayer = controlPlaneLayer.pipe(Layer.provide(StoreLive));

describe("Effect SQL store", () => {
  it.effect("persists deploy, rollback, usage, secrets and domains", () =>
    Effect.gen(function* () {
      const plane = yield* ControlPlane;
      const project = yield* plane.createProject({
        name: "SQL Co",
        slug: Slug.make("sql-co"),
        plan: "team",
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
      assert.strictEqual(second.previousDeploymentId, first.id);

      const rolledBack = yield* plane.rollback({
        environmentId: production.id,
      });
      assert.strictEqual(rolledBack.id, first.id);

      const deployments = yield* plane.listDeployments({
        environmentId: production.id,
      });
      assert.deepStrictEqual(
        deployments.map((deployment: Deployment) => deployment.status),
        ["rolledBack", "active"],
      );

      const period = UsagePeriod.make("2026-12");
      yield* plane.recordUsage({
        appId: app.id,
        environmentId: production.id,
        metric: "monthlyActiveSessions",
        quantity: 4,
        period,
      });
      const totals = yield* plane.usageTotals({ appId: app.id, period });
      assert.strictEqual(totals.monthlyActiveSessions, 4);
      const records = yield* plane.usageRecords({ appId: app.id, period });
      assert.strictEqual(records.length, 1);
      assert.strictEqual(records[0]?.environmentId, production.id);

      const secret = yield* plane.addSecretRef({
        projectId: project.id,
        name: "discord-bot-token",
        provider: "vault",
        locator: "vault://teams/sql-co/discord-bot-token",
      });
      assert.notInclude(secret.locatorHint, "teams/sql-co");

      const domain = yield* plane.addDomain({
        environmentId: production.id,
        hostname: Hostname.make("assistant.example.com"),
      });
      assert.strictEqual(domain.status, "pending");
      const domains = yield* plane.listDomains(production.id);
      assert.strictEqual(domains.length, 1);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("keeps environment aggregates separate", () =>
    Effect.gen(function* () {
      const plane = yield* ControlPlane;
      const project = yield* plane.createProject({
        name: "SQL Isolation",
        slug: Slug.make("sql-isolation"),
        plan: "team",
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
      const period = UsagePeriod.make("2026-12");

      yield* plane.recordUsage({
        appId: app.id,
        environmentId: production.id,
        metric: "traces",
        quantity: 11,
        period,
      });

      const productionTotals = yield* plane.usageTotals({
        appId: app.id,
        environmentId: production.id,
        period,
      });
      const stagingTotals = yield* plane.usageTotals({
        appId: app.id,
        environmentId: staging.id,
        period,
      });
      assert.strictEqual(productionTotals.traces, 11);
      assert.strictEqual(stagingTotals.traces, 0);
    }).pipe(Effect.provide(TestLayer)),
  );
});
