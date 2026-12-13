import { Context, DateTime, Effect, Option, Schema } from "effect";
import { BillingProviderError, type GrantConflict, type StoreError } from "./errors";
import type { EntitlementStoreShape } from "./store";
import { EntitlementRef, GrantSource, type Grant } from "./schema";
import { grantIdFor } from "./schema";

/** A checkout request from a bot interaction. */
export const CheckoutRequest = Schema.Struct({
  subject: Schema.String,
  skuId: Schema.String,
  successUrl: Schema.optional(Schema.String),
  cancelUrl: Schema.optional(Schema.String),
});
export type CheckoutRequest = typeof CheckoutRequest.Type;

/** A provider-hosted checkout session. */
export const CheckoutSession = Schema.Struct({
  id: Schema.String,
  provider: Schema.String,
  subject: Schema.String,
  skuId: Schema.String,
  url: Schema.String,
  expiresAt: Schema.optional(Schema.Finite),
});
export type CheckoutSession = typeof CheckoutSession.Type;

/**
 * A normalized entitlement pulled from a provider.
 *
 * Providers return the current state, not a delta. Sync applies each row
 * idempotently, so a partial retry converges to the provider's view.
 */
export const ProviderEntitlement = Schema.Struct({
  subject: Schema.String,
  planId: Schema.String,
  skuId: Schema.optional(Schema.String),
  entitlements: Schema.Array(EntitlementRef),
  status: Schema.Literals(["active", "revoked"]),
  source: GrantSource,
  idempotencyKey: Schema.String,
  externalId: Schema.optional(Schema.String),
  startsAt: Schema.optional(Schema.Finite),
  expiresAt: Schema.optional(Schema.Finite),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
export type ProviderEntitlement = typeof ProviderEntitlement.Type;

/** A normalized provider webhook, already verified by the provider adapter. */
export const BillingEvent = Schema.Struct({
  id: Schema.String,
  type: Schema.Literals(["grant", "revoke"]),
  subject: Schema.String,
  idempotencyKey: Schema.String,
  entitlements: Schema.Array(EntitlementRef),
  source: GrantSource,
  planId: Schema.optional(Schema.String),
  occurredAt: Schema.Finite,
  expiresAt: Schema.optional(Schema.Finite),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
export type BillingEvent = typeof BillingEvent.Type;

/** A raw webhook delivery handed to a provider adapter. */
export const WebhookRequest = Schema.Struct({
  body: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
  /** The adapter's verification clock; defaults to the wall clock. */
  now: Schema.optional(Schema.Finite),
});
export type WebhookRequest = typeof WebhookRequest.Type;

/** The provider boundary. Implementations may call a network; tests use the fake. */
export interface BillingProviderShape {
  readonly name: string;
  readonly createCheckout: (
    input: CheckoutRequest,
  ) => Effect.Effect<CheckoutSession, BillingProviderError>;
  readonly fetchEntitlements: (
    subject: string,
  ) => Effect.Effect<ReadonlyArray<ProviderEntitlement>, BillingProviderError>;
  readonly parseWebhook: (
    request: WebhookRequest,
  ) => Effect.Effect<ReadonlyArray<BillingEvent>, BillingProviderError>;
}

export class BillingProvider extends Context.Service<BillingProvider, BillingProviderShape>()(
  "@arona/monetization/BillingProvider",
) {}

/** One normalized event applied to the store. */
export interface ProcessedEvent {
  readonly eventId: string;
  readonly type: "grant" | "revoke";
  readonly duplicate: boolean;
  readonly grant: Option.Option<Grant>;
}

/**
 * Applies one normalized event exactly once for a store.
 *
 * The grant and revoke mutations are themselves idempotent, so recording the
 * event after the mutation is safe: a crash between the two only replays an
 * operation that converges to the same row.
 */
export const applyBillingEvent = (
  store: EntitlementStoreShape,
  event: BillingEvent,
): Effect.Effect<ProcessedEvent, StoreError | GrantConflict> =>
  Effect.gen(function* () {
    const grant =
      event.type === "grant"
        ? Option.some(
            yield* store.grant({
              subject: event.subject,
              idempotencyKey: event.idempotencyKey,
              entitlements: event.entitlements,
              source: event.source,
              grantedAt: event.occurredAt,
              ...(event.planId === undefined ? {} : { planId: event.planId }),
              ...(event.expiresAt === undefined ? {} : { expiresAt: event.expiresAt }),
              ...(event.metadata === undefined ? {} : { metadata: event.metadata }),
            }),
          )
        : yield* store.revokeByKey({
            subject: event.subject,
            idempotencyKey: event.idempotencyKey,
            revokedAt: event.occurredAt,
          });
    const fresh = yield* store.recordEvent(event.id, event.occurredAt);
    return {
      eventId: event.id,
      type: event.type,
      duplicate: !fresh,
      grant,
    };
  });

export interface WebhookResult {
  readonly provider: string;
  readonly received: number;
  readonly applied: number;
  readonly duplicates: number;
}

/** Parses and applies a webhook delivery. Replays are counted, not re-applied. */
export const processWebhook = (
  provider: BillingProviderShape,
  store: EntitlementStoreShape,
  request: WebhookRequest,
): Effect.Effect<WebhookResult, BillingProviderError | StoreError | GrantConflict> =>
  Effect.gen(function* () {
    const events = yield* provider.parseWebhook(request);
    const processed = yield* Effect.forEach(events, (event) => applyBillingEvent(store, event), {
      concurrency: 1,
    });
    const duplicates = processed.filter((result) => result.duplicate).length;
    return {
      provider: provider.name,
      received: events.length,
      applied: processed.length - duplicates,
      duplicates,
    };
  });

export interface ProviderSyncResult {
  readonly provider: string;
  readonly subject: string;
  readonly granted: number;
  readonly revoked: number;
  readonly skipped: number;
}

/**
 * Reconciles the store with the provider's current entitlement rows.
 *
 * Running sync twice is a no-op: grants replay on their idempotency key and a
 * revocation for a missing or already-revoked grant is skipped.
 */
export const syncProviderEntitlements = (
  provider: BillingProviderShape,
  store: EntitlementStoreShape,
  subject: string,
): Effect.Effect<ProviderSyncResult, BillingProviderError | StoreError | GrantConflict> =>
  Effect.gen(function* () {
    const remote = yield* provider.fetchEntitlements(subject);
    const now = yield* DateTime.now.pipe(Effect.map(DateTime.toEpochMillis));
    let granted = 0;
    let revoked = 0;
    let skipped = 0;

    for (const entitlement of remote) {
      if (entitlement.status === "active") {
        yield* store.grant({
          subject: entitlement.subject,
          idempotencyKey: entitlement.idempotencyKey,
          entitlements: entitlement.entitlements,
          source: entitlement.source,
          grantedAt: entitlement.startsAt ?? now,
          planId: entitlement.planId,
          ...(entitlement.expiresAt === undefined ? {} : { expiresAt: entitlement.expiresAt }),
          ...(entitlement.metadata === undefined ? {} : { metadata: entitlement.metadata }),
        });
        granted++;
        continue;
      }

      const result = yield* store.revokeByKey({
        subject: entitlement.subject,
        idempotencyKey: entitlement.idempotencyKey,
        revokedAt: now,
      });
      if (Option.isSome(result)) {
        revoked++;
      } else {
        skipped++;
      }
    }

    // The provider snapshot is authoritative: a local grant that is absent
    // from it was cancelled or refunded and must stop granting access.
    const remoteKeys = new Set(remote.map((entitlement) => entitlement.idempotencyKey));
    const local = yield* store.grantsFor(subject);
    for (const grant of local) {
      if (grant.status !== "active" || remoteKeys.has(grant.idempotencyKey)) continue;
      const result = yield* store.revokeByKey({
        subject,
        idempotencyKey: grant.idempotencyKey,
        revokedAt: now,
      });
      if (Option.isSome(result)) revoked++;
    }

    return {
      provider: provider.name,
      subject,
      granted,
      revoked,
      skipped,
    };
  });

/** A provider-side grant key, shared by adapters that use a subscription id. */
export const providerGrantKey = (provider: string, externalId: string): string =>
  `${provider}:${externalId}`;

/** Optionally exposes the store grant id a provider key would create. */
export const grantIdForKey = (idempotencyKey: string): string => grantIdFor(idempotencyKey);
