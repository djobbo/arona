import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import {
  addUsage,
  AppId,
  ControlPlane,
  PlanLimitExceeded,
  controlPlaneLayer,
  MemoryStore,
  Slug,
  overageCents,
  overageUnits,
  planFor,
  previewInvoice,
  type CloudError,
  UsagePeriod,
  type UsageTotals,
} from "../index";

const TestLayer = controlPlaneLayer.pipe(Layer.provide(MemoryStore.layer));

const expectPlanLimit = (error: CloudError): PlanLimitExceeded => {
  if (!Schema.is(PlanLimitExceeded)(error)) {
    throw new Error(`Expected PlanLimitExceeded, got ${error._tag}`);
  }
  return error;
};

const period = UsagePeriod.make("2026-12");

const totals = (overrides: Partial<UsageTotals> = {}): UsageTotals => ({
  appId: AppId.make("app_00000000-0000-0000-0000-000000000000"),
  period,
  monthlyActiveSessions: 0,
  interactions: 0,
  traces: 0,
  updatedAt: 0,
  ...overrides,
});

const setup = (
  plane: ControlPlane["Service"],
  plan: "free" | "team" | "enterprise" = "free",
) =>
  Effect.gen(function* () {
    const project = yield* plane.createProject({
      name: "Acme",
      slug: Slug.make(`acme-${plan}`),
      plan,
    });
    const app = yield* plane.createApp({
      projectId: project.id,
      name: "Assistant",
      slug: Slug.make("assistant"),
    });
    return { project, app };
  });

describe("plan limits and usage", () => {
  it.effect("enforces the app quota before creating a second app", () =>
    Effect.gen(function* () {
      const plane = yield* ControlPlane;
      const { project } = yield* setup(plane);

      const error = yield* plane
        .createApp({
          projectId: project.id,
          name: "Second",
          slug: Slug.make("second"),
        })
        .pipe(Effect.flip);

      const limit = expectPlanLimit(error);
      assert.strictEqual(limit.resource, "apps");
      assert.strictEqual(limit.limit, 1);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("enforces the environment quota", () =>
    Effect.gen(function* () {
      const plane = yield* ControlPlane;
      const { app } = yield* setup(plane);
      yield* plane.createEnvironment({ appId: app.id, name: "production" });
      yield* plane.createEnvironment({ appId: app.id, name: "staging" });

      const error = yield* plane
        .createEnvironment({ appId: app.id, name: "preview" })
        .pipe(Effect.flip);

      const limit = expectPlanLimit(error);
      assert.strictEqual(limit.resource, "environments");
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("rejects usage that would cross a hard cap", () =>
    Effect.gen(function* () {
      const plane = yield* ControlPlane;
      const { app } = yield* setup(plane);

      yield* plane.recordUsage({
        appId: app.id,
        metric: "interactions",
        quantity: 900,
        period,
      });

      const check = yield* plane.checkPlanLimit({
        appId: app.id,
        metric: "interactions",
        quantity: 200,
        period,
      });
      assert.isFalse(check.allowed);
      assert.strictEqual(check.current, 900);
      assert.strictEqual(check.limit, 1_000);

      const error = yield* plane
        .recordUsage({
          appId: app.id,
          metric: "interactions",
          quantity: 200,
          period,
        })
        .pipe(Effect.flip);

      const limit = expectPlanLimit(error);
      assert.strictEqual(limit.current, 900);
      assert.strictEqual(limit.requested, 200);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("aggregates usage across metrics and environments", () =>
    Effect.gen(function* () {
      const plane = yield* ControlPlane;
      const { app } = yield* setup(plane, "team");
      const production = yield* plane.createEnvironment({
        appId: app.id,
        name: "production",
      });
      const staging = yield* plane.createEnvironment({
        appId: app.id,
        name: "staging",
      });

      yield* plane.recordUsage({
        appId: app.id,
        environmentId: production.id,
        metric: "monthlyActiveSessions",
        quantity: 12,
        period,
      });
      yield* plane.recordUsage({
        appId: app.id,
        environmentId: staging.id,
        metric: "monthlyActiveSessions",
        quantity: 8,
        period,
      });
      yield* plane.recordUsage({
        appId: app.id,
        environmentId: production.id,
        metric: "interactions",
        quantity: 40,
        period,
      });
      yield* plane.recordUsage({
        appId: app.id,
        metric: "traces",
        quantity: 500,
        period,
      });

      const appTotals = yield* plane.usageTotals({ appId: app.id, period });
      assert.strictEqual(appTotals.monthlyActiveSessions, 20);
      const records = yield* plane.usageRecords({ appId: app.id, period });
      assert.strictEqual(records.length, 4);
      const productionRecords = yield* plane.usageRecords({
        appId: app.id,
        period,
        environmentId: production.id,
      });
      assert.strictEqual(productionRecords.length, 2);
      assert.strictEqual(productionRecords[0]?.period, period);
      assert.strictEqual(appTotals.interactions, 40);
      assert.strictEqual(appTotals.traces, 500);

      const stagingTotals = yield* plane.usageTotals({
        appId: app.id,
        environmentId: staging.id,
        period,
      });
      assert.strictEqual(stagingTotals.monthlyActiveSessions, 8);
      assert.strictEqual(stagingTotals.interactions, 0);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("raises quota after a plan upgrade", () =>
    Effect.gen(function* () {
      const plane = yield* ControlPlane;
      const { project, app } = yield* setup(plane);
      yield* plane
        .createApp({
          projectId: project.id,
          name: "Second",
          slug: Slug.make("second"),
        })
        .pipe(Effect.flip);

      yield* plane.updatePlan(project.id, "team");
      const second = yield* plane.createApp({
        projectId: project.id,
        name: "Second",
        slug: Slug.make("second"),
      });
      assert.strictEqual(second.projectId, project.id);

      yield* plane.recordUsage({
        appId: app.id,
        metric: "interactions",
        quantity: 900,
        period,
      });
      const updated = yield* plane.recordUsage({
        appId: app.id,
        metric: "interactions",
        quantity: 200,
        period,
      });
      assert.strictEqual(updated.interactions, 1_100);
    }).pipe(Effect.provide(TestLayer)),
  );
});

describe("billing preview", () => {
  it("charges only units above the included allowance", () => {
    const team = planFor("team");
    const allowance = team.allowances.monthlyActiveSessions;
    assert.strictEqual(overageUnits(allowance, 5_000), 0);
    assert.strictEqual(overageUnits(allowance, 5_001), 1);
    assert.strictEqual(overageCents(allowance, 6_000), 200);
  });

  it("builds a provider-neutral invoice preview", () => {
    const invoice = previewInvoice(
      "team",
      period,
      AppId.make("app_00000000-0000-0000-0000-000000000000"),
      totals({
        monthlyActiveSessions: 6_000,
        interactions: 200_000,
        traces: 2_500_000,
      }),
    );
    assert.strictEqual(invoice.basePriceCents, 4_900);
    assert.strictEqual(invoice.lines[0]?.overageUnits, 1_000);
    assert.strictEqual(invoice.lines[0]?.overageCents, 200);
    assert.strictEqual(invoice.lines[2]?.overageCents, 500);
    assert.strictEqual(invoice.totalCents, 5_600);
  });

  it.prop(
    "adding usage metrics is order independent",
    [Schema.Int, Schema.Int],
    ([left, right]) => {
      const base = totals();
      const forward = addUsage(
        addUsage(base, "interactions", left, 1),
        "traces",
        right,
        1,
      );
      const backward = addUsage(
        addUsage(base, "traces", right, 1),
        "interactions",
        left,
        1,
      );
      return (
        forward.interactions === backward.interactions &&
        forward.traces === backward.traces
      );
    },
  );

  it.prop(
    "overage is monotonic in usage",
    [Schema.Int, Schema.Int],
    ([left, right]) => {
      const allowance = planFor("team").allowances.monthlyActiveSessions;
      const low = Math.min(left, right);
      const high = Math.max(left, right);
      return overageUnits(allowance, high) >= overageUnits(allowance, low);
    },
  );

  it.effect("returns a preview without a payment provider", () =>
    Effect.gen(function* () {
      const plane = yield* ControlPlane;
      const { app } = yield* setup(plane, "team");
      yield* plane.recordUsage({
        appId: app.id,
        metric: "monthlyActiveSessions",
        quantity: 6_000,
        period,
      });
      const invoice = yield* plane.invoicePreview({ appId: app.id, period });
      assert.strictEqual(invoice.plan, "team");
      assert.strictEqual(invoice.totalCents, 5_100);
    }).pipe(Effect.provide(TestLayer)),
  );
});
