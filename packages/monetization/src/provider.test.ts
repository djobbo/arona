import { Effect } from "effect";
import { describe, expect, it } from "@effect/vitest";
import {
  processWebhook,
  syncProviderEntitlements,
  type BillingEvent,
  type ProviderEntitlement,
} from "./billing";
import { externalBillingProvider, type ExternalBillingTransport } from "./provider-external";
import { fakeBillingProvider } from "./provider-fake";
import { plan, sku, usd } from "./schema";
import { MemoryStore } from "./store-memory";

const now = 3_000_000;

const pro = plan({
  id: "pro",
  name: "Pro",
  price: usd(1200),
  interval: "month",
  entitlements: [{ feature: "priority-support" }],
});

const proSku = sku({
  id: "sku-pro-monthly",
  planId: "pro",
  provider: "fake",
  externalId: "price_pro",
  kind: "subscription",
  active: true,
});

const remoteEntitlement = (status: "active" | "revoked"): ProviderEntitlement => ({
  subject: "user-1",
  planId: "pro",
  skuId: "sku-pro-monthly",
  entitlements: [{ feature: "priority-support" }],
  status,
  source: "provider",
  idempotencyKey: "fake:sub-1",
  externalId: "sub-1",
  startsAt: now - 1000,
  expiresAt: now + 30 * 86_400_000,
});

const event: BillingEvent = {
  id: "evt-1",
  type: "grant",
  subject: "user-1",
  idempotencyKey: "fake:sub-1",
  entitlements: [{ feature: "priority-support" }],
  source: "provider",
  planId: "pro",
  occurredAt: now,
  expiresAt: now + 30 * 86_400_000,
};

describe("fake billing provider", () => {
  it.effect("creates deterministic checkouts with no network", () =>
    Effect.gen(function* () {
      const provider = yield* fakeBillingProvider({ skus: [proSku] });
      const first = yield* provider.createCheckout({
        subject: "user-1",
        skuId: "sku-pro-monthly",
      });
      const second = yield* provider.createCheckout({
        subject: "user-1",
        skuId: "sku-pro-monthly",
      });
      expect(first.id).toBe("checkout_1");
      expect(second.id).toBe("checkout_2");
      expect(first.url).toBe("https://fake.billing/checkout/1?sku=sku-pro-monthly&subject=user-1");
    }),
  );

  it.effect("rejects an unknown SKU with a typed provider error", () =>
    Effect.gen(function* () {
      const provider = yield* fakeBillingProvider({ skus: [proSku] });
      const error = yield* provider
        .createCheckout({ subject: "user-1", skuId: "missing" })
        .pipe(Effect.flip);
      expect(error.provider).toBe("fake");
      expect(error.message).toContain("Unknown SKU");
    }),
  );
});

describe("webhooks and sync", () => {
  it.effect("applies a webhook once and counts the duplicate", () =>
    Effect.gen(function* () {
      const provider = yield* fakeBillingProvider({ skus: [proSku] });
      const store = yield* MemoryStore.make;
      const request = provider.webhookRequest(event);

      const first = yield* processWebhook(provider, store, request);
      expect(first).toMatchObject({ received: 1, applied: 1, duplicates: 0 });
      expect(yield* store.grantsFor("user-1")).toHaveLength(1);

      const second = yield* processWebhook(provider, store, request);
      expect(second).toMatchObject({ received: 1, applied: 0, duplicates: 1 });
      expect(yield* store.grantsFor("user-1")).toHaveLength(1);
    }),
  );

  it.effect("applies an array of events in one delivery", () =>
    Effect.gen(function* () {
      const provider = yield* fakeBillingProvider();
      const store = yield* MemoryStore.make;
      const revoke: BillingEvent = {
        ...event,
        id: "evt-2",
        type: "revoke",
        occurredAt: now + 10,
      };
      const request = provider.webhookRequest(event);
      const batch = {
        ...request,
        body: `[${request.body},${provider.encodeWebhook(revoke)}]`,
      };
      const result = yield* processWebhook(provider, store, batch);
      expect(result).toMatchObject({ received: 2, applied: 2, duplicates: 0 });
      const grant = (yield* store.grantsFor("user-1"))[0];
      expect(grant?.status).toBe("revoked");
    }),
  );

  it.effect("reconciles active and revoked provider rows", () =>
    Effect.gen(function* () {
      const provider = yield* fakeBillingProvider({
        entitlements: [remoteEntitlement("active")],
      });
      const store = yield* MemoryStore.make;

      const first = yield* syncProviderEntitlements(provider, store, "user-1");
      expect(first).toMatchObject({ granted: 1, revoked: 0 });
      const second = yield* syncProviderEntitlements(provider, store, "user-1");
      expect(second).toMatchObject({ granted: 1, revoked: 0 });
      expect(yield* store.grantsFor("user-1")).toHaveLength(1);

      yield* provider.seed([remoteEntitlement("revoked")]);
      const third = yield* syncProviderEntitlements(provider, store, "user-1");
      expect(third).toMatchObject({ granted: 0, revoked: 1 });
      expect(yield* store.entitlementsFor("user-1", now + 1000)).toHaveLength(0);
    }),
  );

  it.effect("revokes a local grant that disappears from the provider snapshot", () =>
    Effect.gen(function* () {
      const provider = yield* fakeBillingProvider({
        entitlements: [remoteEntitlement("active")],
      });
      const store = yield* MemoryStore.make;
      yield* syncProviderEntitlements(provider, store, "user-1");
      expect(yield* store.entitlementsFor("user-1", now + 1000)).toHaveLength(1);

      yield* provider.seed([]);
      const result = yield* syncProviderEntitlements(provider, store, "user-1");
      expect(result.revoked).toBe(1);
      expect(yield* store.entitlementsFor("user-1", now + 1000)).toHaveLength(0);
    }),
  );
});

describe("external provider adapter", () => {
  it.effect("maps external SKUs and entitlement state through an app-owned transport", () =>
    Effect.gen(function* () {
      const transport: ExternalBillingTransport = {
        createCheckout: (input) =>
          Effect.succeed({
            id: "checkout-external",
            provider: "acme",
            subject: input.subject,
            skuId: input.skuId,
            url: `https://acme.test/${input.skuId}`,
          }),
        listEntitlements: (subject) =>
          Effect.succeed([
            {
              externalId: "sub-acme-1",
              subject,
              skuId: "price_pro",
              status: "active" as const,
              startedAt: now,
              endsAt: now + 86_400_000,
            },
          ]),
        parseWebhook: () => Effect.succeed([]),
      };
      const provider = externalBillingProvider({
        name: "acme",
        plans: [pro],
        skus: [{ ...proSku, provider: "acme" }],
        transport,
      });
      const remote = yield* provider.fetchEntitlements("user-1");
      expect(remote).toHaveLength(1);
      expect(remote[0]).toMatchObject({
        planId: "pro",
        status: "active",
        idempotencyKey: "acme:sub-acme-1",
        entitlements: [{ feature: "priority-support" }],
      });

      const store = yield* MemoryStore.make;
      const result = yield* syncProviderEntitlements(provider, store, "user-1");
      expect(result.granted).toBe(1);
      const access = yield* store.entitlementsFor("user-1", now + 1000);
      expect(access.map((entitlement) => entitlement.feature)).toEqual(["priority-support"]);
    }),
  );

  it.effect("reports an unknown external SKU as a provider error", () =>
    Effect.gen(function* () {
      const transport: ExternalBillingTransport = {
        createCheckout: () => Effect.die(new Error("unused")),
        listEntitlements: (subject) =>
          Effect.succeed([
            {
              externalId: "sub-x",
              subject,
              skuId: "unknown",
              status: "active" as const,
            },
          ]),
        parseWebhook: () => Effect.succeed([]),
      };
      const provider = externalBillingProvider({
        name: "acme",
        plans: [pro],
        skus: [proSku],
        transport,
      });
      const error = yield* provider.fetchEntitlements("user-1").pipe(Effect.flip);
      expect(error.message).toContain("Unknown SKU unknown");
    }),
  );
});
