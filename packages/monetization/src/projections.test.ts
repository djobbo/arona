import { Effect, Option } from "effect";
import { describe, expect, it } from "@effect/vitest";
import * as Schema from "./schema";
import * as Store from "./store";
import * as StoreMemory from "./store-memory";

const now = 1_000_000;

const plan: Schema.Plan = {
  id: "pro",
  name: "Pro",
  price: { amount: 1200, currency: "usd" },
  interval: "month",
  entitlements: [{ feature: "priority-support" }],
};

const sku: Schema.Sku = {
  id: "pro-monthly",
  planId: "pro",
  provider: "stripe",
  kind: "subscription",
  active: true,
};

describe("entitlement store projections", () => {
  it.effect("exposes only the operations of its slice", () =>
    Effect.gen(function* () {
      const store = yield* StoreMemory.MemoryStore.make;
      const { catalog, grants, trials, entitlements } = Store.projectEntitlementStore(store);

      expect(Object.keys(catalog).sort()).toEqual([
        "getPlan",
        "getSku",
        "listPlans",
        "listSkus",
        "putPlan",
        "putSku",
      ]);
      expect(Object.keys(grants).sort()).toEqual([
        "getGrant",
        "grant",
        "grantsFor",
        "revoke",
        "revokeByKey",
      ]);
      expect(Object.keys(trials).sort()).toEqual([
        "endTrial",
        "startTrial",
        "trialFor",
        "trialsFor",
      ]);
      expect(Object.keys(entitlements).sort()).toEqual(["entitlementsFor", "hasEntitlement"]);

      // @ts-expect-error - the catalog cannot grant
      expect(catalog.grant).toBeUndefined();
    }),
  );

  it.effect("delegates every slice to the same store", () =>
    Effect.gen(function* () {
      const store = yield* StoreMemory.MemoryStore.make;
      const { catalog, grants, trials, entitlements } = Store.projectEntitlementStore(store);

      yield* catalog.putPlan(plan);
      yield* catalog.putSku(sku);
      expect((yield* catalog.listPlans).map((entry) => entry.id)).toEqual(["pro"]);
      expect(Option.getOrThrow(yield* catalog.getSku("pro-monthly")).planId).toBe("pro");

      const grant = yield* grants.grant({
        subject: "user-1",
        idempotencyKey: "sub-1",
        planId: "pro",
        entitlements: [{ feature: "priority-support" }],
        source: "provider",
        grantedAt: now,
      });
      expect((yield* grants.grantsFor("user-1")).map((entry) => entry.id)).toEqual([grant.id]);
      expect((yield* store.getGrant(grant.id)).pipe(Option.map((entry) => entry.id))).toEqual(
        Option.some(grant.id),
      );

      expect(yield* entitlements.hasEntitlement("user-1", "priority-support", now)).toBe(true);
      expect(
        (yield* entitlements.entitlementsFor("user-1", now)).map((entry) => entry.feature),
      ).toContain("priority-support");

      const trial = yield* trials.startTrial({
        subject: "user-1",
        planId: "pro",
        entitlements: [{ feature: "long-memory" }],
        startedAt: now,
        expiresAt: now + 1_000,
      });
      expect((yield* trials.trialsFor("user-1")).map((entry) => entry.id)).toEqual([trial.id]);

      yield* grants.revokeByKey({
        subject: "user-1",
        idempotencyKey: "sub-1",
        revokedAt: now + 10,
      });
      expect(yield* entitlements.hasEntitlement("user-1", "priority-support", now)).toBe(false);
    }),
  );
});
