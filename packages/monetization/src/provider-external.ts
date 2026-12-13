import { DateTime, Effect, Schema } from "effect";
import { BillingProviderError } from "./errors";
import {
  CheckoutSession,
  providerGrantKey,
  type BillingEvent,
  type BillingProviderShape,
  type CheckoutRequest,
  type ProviderEntitlement,
  type WebhookRequest,
} from "./billing";
import type { Plan, Sku } from "./schema";

/** A provider-neutral entitlement row returned by an external billing API. */
export const ExternalEntitlement = Schema.Struct({
  externalId: Schema.String,
  subject: Schema.String,
  skuId: Schema.String,
  status: Schema.Literals(["active", "revoked"]),
  startedAt: Schema.optional(Schema.Finite),
  endsAt: Schema.optional(Schema.Finite),
});
export type ExternalEntitlement = typeof ExternalEntitlement.Type;

/**
 * The transport an application supplies for its billing vendor.
 *
 * The monetization package deliberately has no vendor SDK dependency; the
 * application owns HTTP, authentication, and signature verification here.
 */
export interface ExternalBillingTransport {
  readonly createCheckout: (
    input: CheckoutRequest,
  ) => Effect.Effect<CheckoutSession, BillingProviderError>;
  readonly listEntitlements: (
    subject: string,
  ) => Effect.Effect<ReadonlyArray<ExternalEntitlement>, BillingProviderError>;
  readonly parseWebhook: (
    request: WebhookRequest,
  ) => Effect.Effect<ReadonlyArray<BillingEvent>, BillingProviderError>;
}

export interface ExternalBillingConfig {
  readonly name: string;
  readonly plans: ReadonlyArray<Plan>;
  readonly skus: ReadonlyArray<Sku>;
  readonly transport: ExternalBillingTransport;
}

const mappingError = (provider: string, message: string): BillingProviderError =>
  new BillingProviderError({
    provider,
    operation: "mapEntitlement",
    message,
    code: "monetization/provider",
    repair: "Add the provider SKU and plan to the external billing config.",
  });

/**
 * An adapter for a generic external billing provider.
 *
 * It maps provider SKUs to plans and normalizes entitlement state, while the
 * transport stays application-owned. No network code lives in this package.
 */
export const externalBillingProvider = (config: ExternalBillingConfig): BillingProviderShape => {
  const mapEntitlement = (
    external: ExternalEntitlement,
    now: number,
  ): Effect.Effect<ProviderEntitlement, BillingProviderError> =>
    Effect.gen(function* () {
      const sku = config.skus.find(
        (candidate) =>
          candidate.provider === config.name &&
          (candidate.externalId === external.skuId || candidate.id === external.skuId),
      );
      if (sku === undefined) {
        return yield* mappingError(config.name, `Unknown SKU ${external.skuId}`);
      }
      const plan = config.plans.find((candidate) => candidate.id === sku.planId);
      if (plan === undefined) {
        return yield* mappingError(config.name, `Unknown plan ${sku.planId} for SKU ${sku.id}`);
      }
      const ended =
        external.status === "revoked" || (external.endsAt !== undefined && external.endsAt <= now);
      return {
        subject: external.subject,
        planId: plan.id,
        skuId: sku.id,
        entitlements: plan.entitlements,
        status: ended ? "revoked" : "active",
        source: "provider",
        idempotencyKey: providerGrantKey(config.name, external.externalId),
        externalId: external.externalId,
        ...(external.startedAt === undefined ? {} : { startsAt: external.startedAt }),
        ...(external.endsAt === undefined ? {} : { expiresAt: external.endsAt }),
      };
    });

  return {
    name: config.name,
    createCheckout: config.transport.createCheckout,
    fetchEntitlements: (subject) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now.pipe(Effect.map(DateTime.toEpochMillis));
        const remote = yield* config.transport.listEntitlements(subject);
        return yield* Effect.forEach(remote, (entitlement) => mapEntitlement(entitlement, now), {
          concurrency: 1,
        });
      }),
    parseWebhook: config.transport.parseWebhook,
  };
};
