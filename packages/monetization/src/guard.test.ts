import { Effect, Option } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { EntitlementDenied } from "./errors";
import { checkEntitlement, requireEntitlement } from "./guard";
import { feature, plan, usd } from "./schema";
import { EntitlementStore } from "./store";
import { MemoryStore } from "./store-memory";

const now = 2_000_000;

const free = plan({
  id: "free",
  name: "Free",
  price: usd(0),
  interval: "month",
  entitlements: [{ feature: "interaction-routing" }],
});

const pro = plan({
  id: "pro",
  name: "Pro",
  price: usd(1200),
  interval: "month",
  entitlements: [{ feature: "interaction-routing" }, { feature: "priority-support" }],
  trialDays: 7,
});

const features = [
  feature({
    id: "interaction-routing",
    name: "Interaction routing",
    core: true,
  }),
  feature({
    id: "priority-support",
    name: "Priority support",
    description: "Answers within one business day",
    core: false,
  }),
];

const seed = Effect.gen(function* () {
  const store = yield* MemoryStore.make;
  yield* store.putPlan(free);
  yield* store.putPlan(pro);
  return store;
});

describe("requireEntitlement", () => {
  it.effect("passes with an active grant", () =>
    Effect.gen(function* () {
      const store = yield* seed;
      yield* store.grant({
        subject: "user-1",
        idempotencyKey: "sub-1",
        planId: "pro",
        entitlements: [{ feature: "priority-support" }],
        source: "provider",
        grantedAt: now,
      });
      const access = yield* requireEntitlement({
        subject: "user-1",
        feature: "priority-support",
        now,
      }).pipe(Effect.provideService(EntitlementStore, store));
      expect(access.feature).toBe("priority-support");
      expect(access.planId).toBe("pro");
    }),
  );

  it.effect("returns a typed denial with renderable paywall content", () =>
    Effect.gen(function* () {
      const store = yield* seed;
      const error = yield* requireEntitlement({
        subject: "user-1",
        feature: "priority-support",
        now,
        featureCatalog: features,
        upgradeUrl: "https://example.test/upgrade",
      }).pipe(Effect.provideService(EntitlementStore, store), Effect.flip);

      expect(error).toBeInstanceOf(EntitlementDenied);
      if (!(error instanceof EntitlementDenied)) return;
      expect(error.reason).toBe("missing");
      expect(error.requiredPlanId).toBe("pro");
      expect(error.paywall.headline).toContain("Upgrade");
      expect(error.paywall.requiredFeature).toBe("priority-support");
      expect(error.paywall.upgradeUrl).toBe("https://example.test/upgrade");
      expect(error.paywall.plans.map((paywallPlan) => paywallPlan.name)).toEqual(["Free", "Pro"]);
      const required = error.paywall.features.find(
        (paywallFeature) => paywallFeature.id === "priority-support",
      );
      expect(required?.required).toBe(true);
      expect(required?.includedIn).toEqual(["pro"]);
    }),
  );

  it.effect("reports an expired grant distinctly", () =>
    Effect.gen(function* () {
      const store = yield* seed;
      yield* store.grant({
        subject: "user-1",
        idempotencyKey: "sub-expired",
        planId: "pro",
        entitlements: [{ feature: "priority-support" }],
        source: "provider",
        grantedAt: now,
        expiresAt: now - 1,
      });
      const error = yield* requireEntitlement({
        subject: "user-1",
        feature: "priority-support",
        now,
      }).pipe(Effect.provideService(EntitlementStore, store), Effect.flip);
      expect(error).toBeInstanceOf(EntitlementDenied);
      if (error instanceof EntitlementDenied) {
        expect(error.reason).toBe("expired");
      }
    }),
  );

  it.effect("allows an active trial and reports an ended one", () =>
    Effect.gen(function* () {
      const store = yield* seed;
      const trial = yield* store.startTrial({
        subject: "user-1",
        planId: "pro",
        entitlements: [{ feature: "priority-support" }],
        startedAt: now,
        expiresAt: now + 3 * 86_400_000,
      });
      const access = yield* requireEntitlement({
        subject: "user-1",
        feature: "priority-support",
        now,
      }).pipe(Effect.provideService(EntitlementStore, store));
      expect(access.source).toBe("trial");
      expect(access.trialId).toBe(trial.id);

      const beforeEnd = yield* checkEntitlement("user-1", "priority-support", now).pipe(
        Effect.provideService(EntitlementStore, store),
      );
      expect(Option.isSome(beforeEnd)).toBe(true);

      yield* store.endTrial({ subject: "user-1", planId: "pro", endedAt: now + 10 });
      const error = yield* requireEntitlement({
        subject: "user-1",
        feature: "priority-support",
        now: now + 20,
      }).pipe(Effect.provideService(EntitlementStore, store), Effect.flip);
      expect(error).toBeInstanceOf(EntitlementDenied);
      if (error instanceof EntitlementDenied) {
        expect(error.reason).toBe("trial-expired");
        expect(error.paywall.trial?.expired).toBe(true);
      }
    }),
  );

  it.effect("treats a core feature as allowed when its plan grants it", () =>
    Effect.gen(function* () {
      const store = yield* seed;
      yield* store.grant({
        subject: "user-1",
        idempotencyKey: "free",
        planId: "free",
        entitlements: [{ feature: "interaction-routing" }],
        source: "manual",
        grantedAt: now,
      });
      const access = yield* requireEntitlement({
        subject: "user-1",
        feature: "interaction-routing",
        now,
      }).pipe(Effect.provideService(EntitlementStore, store));
      expect(access.feature).toBe("interaction-routing");
    }),
  );
});
