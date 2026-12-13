import { DateTime, Option, Schema } from "effect";
import { providerGrantKey, type ProviderEntitlement } from "./billing";
import { EntitlementRef } from "./schema";

/**
 * Discord entitlements use snake_case on the wire. These types mirror the
 * Premium Apps entitlement object without importing a Discord SDK.
 */
export const DiscordEntitlement = Schema.Struct({
  id: Schema.String,
  sku_id: Schema.String,
  application_id: Schema.String,
  user_id: Schema.optional(Schema.String),
  guild_id: Schema.optional(Schema.String),
  /** Discord's entitlement kind: purchase, premium subscription, gift, or quest. */
  type: Schema.Int,
  deleted: Schema.Boolean,
  starts_at: Schema.optional(Schema.NullOr(Schema.String)),
  ends_at: Schema.optional(Schema.NullOr(Schema.String)),
  consumed: Schema.optional(Schema.Boolean),
});
export type DiscordEntitlement = typeof DiscordEntitlement.Type;

/** Discord's documented entitlement kinds. */
export const DiscordEntitlementType = {
  purchase: 1,
  premiumSubscription: 2,
  developerGift: 3,
  quest: 4,
} as const;

export type DiscordEntitlementType =
  (typeof DiscordEntitlementType)[keyof typeof DiscordEntitlementType];

/** How one Discord SKU maps to an Arona plan. */
export const DiscordPremiumSku = Schema.Struct({
  skuId: Schema.String,
  planId: Schema.String,
  entitlements: Schema.Array(EntitlementRef),
});
export type DiscordPremiumSku = typeof DiscordPremiumSku.Type;

export const DiscordPremiumConfig = Schema.Struct({
  applicationId: Schema.String,
  skus: Schema.Array(DiscordPremiumSku),
});
export type DiscordPremiumConfig = typeof DiscordPremiumConfig.Type;

export const DiscordSkipReason = Schema.Literals([
  "other-application",
  "unknown-sku",
  "missing-subject",
  "invalid-timestamp",
]);
export type DiscordSkipReason = typeof DiscordSkipReason.Type;

export interface DiscordSkippedEntitlement {
  readonly id: string;
  readonly reason: DiscordSkipReason;
}

export interface DiscordSyncResult {
  readonly entitlements: ReadonlyArray<ProviderEntitlement>;
  readonly skipped: ReadonlyArray<DiscordSkippedEntitlement>;
}

type ParsedTimestamp =
  | { readonly ok: true; readonly millis: number | undefined }
  | { readonly ok: false };

const parseTimestamp = (value: string | null | undefined): ParsedTimestamp => {
  if (value === undefined || value === null) return { ok: true, millis: undefined };
  const parsed = DateTime.make(value);
  return Option.isNone(parsed)
    ? { ok: false }
    : { ok: true, millis: DateTime.toEpochMillis(parsed.value) };
};

type Mapped =
  | { readonly ok: true; readonly entitlement: ProviderEntitlement }
  | { readonly ok: false; readonly reason: DiscordSkipReason };

const mapOne = (
  config: DiscordPremiumConfig,
  entitlement: DiscordEntitlement,
  now: number,
): Mapped => {
  if (entitlement.application_id !== config.applicationId) {
    return { ok: false, reason: "other-application" };
  }
  const sku = config.skus.find((candidate) => candidate.skuId === entitlement.sku_id);
  if (sku === undefined) return { ok: false, reason: "unknown-sku" };
  // A guild subscription contains the purchaser's user id and the entitled
  // guild id. The guild is the tenant that receives premium access.
  const subject = entitlement.guild_id ?? entitlement.user_id;
  if (subject === undefined) return { ok: false, reason: "missing-subject" };

  const startsAt = parseTimestamp(entitlement.starts_at);
  const endsAt = parseTimestamp(entitlement.ends_at);
  if (!startsAt.ok || !endsAt.ok) {
    return { ok: false, reason: "invalid-timestamp" };
  }

  const ended = entitlement.deleted || (endsAt.millis !== undefined && endsAt.millis <= now);
  return {
    ok: true,
    entitlement: {
      subject,
      planId: sku.planId,
      skuId: sku.skuId,
      entitlements: sku.entitlements,
      status: ended ? "revoked" : "active",
      source: "premium_app",
      idempotencyKey: providerGrantKey("discord", entitlement.id),
      externalId: entitlement.id,
      ...(startsAt.millis === undefined ? {} : { startsAt: startsAt.millis }),
      ...(endsAt.millis === undefined ? {} : { expiresAt: endsAt.millis }),
    },
  };
};

/**
 * Maps a Discord Premium Apps entitlement snapshot to normalized entitlements.
 *
 * Pass the full snapshot from `GET /applications/{id}/entitlements`. Unknown
 * SKUs, other applications, and malformed timestamps are reported as skipped
 * instead of silently becoming access.
 */
export const syncDiscordEntitlements = (
  config: DiscordPremiumConfig,
  entitlements: ReadonlyArray<DiscordEntitlement>,
  now: number,
): DiscordSyncResult => {
  const mapped: ProviderEntitlement[] = [];
  const skipped: DiscordSkippedEntitlement[] = [];
  for (const entitlement of entitlements) {
    const result = mapOne(config, entitlement, now);
    if (result.ok) {
      mapped.push(result.entitlement);
    } else {
      skipped.push({ id: entitlement.id, reason: result.reason });
    }
  }
  return { entitlements: mapped, skipped };
};
