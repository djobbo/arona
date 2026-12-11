import { Schema } from "effect";

/**
 * The commercial vocabulary for an Arona bot.
 *
 * Everything here is a `Schema`, so a catalog can be validated at startup and
 * persisted in any store. Money is minor units (cents) with an explicit
 * currency; timestamps are epoch milliseconds.
 */

export const Currency = Schema.Literals(["usd", "eur", "gbp"]);
export type Currency = typeof Currency.Type;

export const Money = Schema.Struct({
  /** Minor units, for example 1200 is $12.00. */
  amount: Schema.Natural,
  currency: Currency,
});
export type Money = typeof Money.Type;

export const MoneyInterval = Schema.Literals(["month", "year", "one_time"]);
export type MoneyInterval = typeof MoneyInterval.Type;

/** A feature a plan can include. `core` features must never be paid-gated. */
export const Feature = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.String),
  core: Schema.Boolean,
});
export type Feature = typeof Feature.Type;

/** One feature a plan grants, with an optional numeric allowance. */
export const EntitlementRef = Schema.Struct({
  feature: Schema.String,
  /** A plan-specific allowance, such as 10_000 messages per month. */
  limit: Schema.optional(Schema.Natural),
});
export type EntitlementRef = typeof EntitlementRef.Type;

export const Plan = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.String),
  price: Money,
  interval: MoneyInterval,
  entitlements: Schema.Array(EntitlementRef),
  trialDays: Schema.optional(Schema.Natural),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
export type Plan = typeof Plan.Type;

export const SkuKind = Schema.Literals(["subscription", "one_time", "premium_app"]);
export type SkuKind = typeof SkuKind.Type;

/** A purchasable unit that maps a provider price to a plan. */
export const Sku = Schema.Struct({
  id: Schema.String,
  planId: Schema.String,
  /** The billing provider that owns this SKU, such as `stripe` or `discord`. */
  provider: Schema.String,
  /** The provider's own identifier for the price or SKU. */
  externalId: Schema.optional(Schema.String),
  kind: SkuKind,
  active: Schema.Boolean,
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
export type Sku = typeof Sku.Type;

export const GrantSource = Schema.Literals(["provider", "trial", "manual", "premium_app"]);
export type GrantSource = typeof GrantSource.Type;

export const GrantStatus = Schema.Literals(["active", "revoked", "expired"]);
export type GrantStatus = typeof GrantStatus.Type;

/** The input to an idempotent grant. */
export const GrantInput = Schema.Struct({
  subject: Schema.String,
  /** Stable key from the provider, such as a subscription id. */
  idempotencyKey: Schema.String,
  planId: Schema.optional(Schema.String),
  entitlements: Schema.Array(EntitlementRef),
  source: GrantSource,
  grantedAt: Schema.Finite,
  expiresAt: Schema.optional(Schema.Finite),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
export type GrantInput = typeof GrantInput.Type;

/** A durable, idempotent grant of features to one subject. */
export const Grant = Schema.Struct({
  id: Schema.String,
  idempotencyKey: Schema.String,
  subject: Schema.String,
  planId: Schema.optional(Schema.String),
  entitlements: Schema.Array(EntitlementRef),
  source: GrantSource,
  status: GrantStatus,
  grantedAt: Schema.Finite,
  expiresAt: Schema.optional(Schema.Finite),
  revokedAt: Schema.optional(Schema.Finite),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
export type Grant = typeof Grant.Type;

export const RevokeGrantInput = Schema.Struct({
  subject: Schema.String,
  grantId: Schema.String,
  revokedAt: Schema.Finite,
});
export type RevokeGrantInput = typeof RevokeGrantInput.Type;

export const RevokeGrantByKeyInput = Schema.Struct({
  subject: Schema.String,
  idempotencyKey: Schema.String,
  revokedAt: Schema.Finite,
});
export type RevokeGrantByKeyInput = typeof RevokeGrantByKeyInput.Type;

export const TrialInput = Schema.Struct({
  subject: Schema.String,
  planId: Schema.String,
  entitlements: Schema.Array(EntitlementRef),
  startedAt: Schema.Finite,
  expiresAt: Schema.Finite,
});
export type TrialInput = typeof TrialInput.Type;

export const Trial = Schema.Struct({
  id: Schema.String,
  subject: Schema.String,
  planId: Schema.String,
  entitlements: Schema.Array(EntitlementRef),
  startedAt: Schema.Finite,
  expiresAt: Schema.Finite,
  endedAt: Schema.optional(Schema.Finite),
});
export type Trial = typeof Trial.Type;

export const EndTrialInput = Schema.Struct({
  subject: Schema.String,
  planId: Schema.String,
  endedAt: Schema.Finite,
});
export type EndTrialInput = typeof EndTrialInput.Type;

/**
 * The resolved access for one feature at one instant.
 *
 * This is a projection, not a stored row: expiry and revocation are applied by
 * the store when the store reads.
 */
export const Entitlement = Schema.Struct({
  subject: Schema.String,
  feature: Schema.String,
  limit: Schema.optional(Schema.Natural),
  planId: Schema.optional(Schema.String),
  source: GrantSource,
  grantId: Schema.optional(Schema.String),
  trialId: Schema.optional(Schema.String),
  expiresAt: Schema.optional(Schema.Finite),
});
export type Entitlement = typeof Entitlement.Type;

/* Paywall content --------------------------------------------------------- */

export const PlatformDegradation = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
});
export type PlatformDegradation = typeof PlatformDegradation.Type;

export const PaywallPlan = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  priceLabel: Schema.String,
  intervalLabel: Schema.String,
  highlighted: Schema.Boolean,
  trialDays: Schema.optional(Schema.Natural),
});
export type PaywallPlan = typeof PaywallPlan.Type;

export const PaywallFeature = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.String),
  /** Plan ids that include this feature. */
  includedIn: Schema.Array(Schema.String),
  /** The feature that triggered the paywall. */
  required: Schema.Boolean,
});
export type PaywallFeature = typeof PaywallFeature.Type;

export const TrialReminder = Schema.Struct({
  planId: Schema.optional(Schema.String),
  endsAt: Schema.Finite,
  daysRemaining: Schema.Int,
  expired: Schema.Boolean,
});
export type TrialReminder = typeof TrialReminder.Type;

/** Everything a platform renderer needs, independent of Discord or Slack. */
export const PaywallContent = Schema.Struct({
  headline: Schema.String,
  body: Schema.String,
  plans: Schema.Array(PaywallPlan),
  features: Schema.Array(PaywallFeature),
  currentPlanId: Schema.optional(Schema.String),
  recommendedPlanId: Schema.optional(Schema.String),
  requiredFeature: Schema.optional(Schema.String),
  trial: Schema.optional(TrialReminder),
  upgradeLabel: Schema.String,
  upgradeUrl: Schema.optional(Schema.String),
  footer: Schema.optional(Schema.String),
});
export type PaywallContent = typeof PaywallContent.Type;

/* Constructors ------------------------------------------------------------ */

/** Builds and validates a plan from untrusted catalog data. */
export const plan = (input: Schema.Codec.Encoded<typeof Plan>): Plan =>
  Schema.decodeSync(Plan)(input);

/** Builds and validates a SKU from untrusted catalog data. */
export const sku = (input: Schema.Codec.Encoded<typeof Sku>): Sku => Schema.decodeSync(Sku)(input);

/** Builds and validates a feature from untrusted catalog data. */
export const feature = (input: Schema.Codec.Encoded<typeof Feature>): Feature =>
  Schema.decodeSync(Feature)(input);

/** A USD price in minor units. */
export const usd = (amount: number): Money => ({ amount, currency: "usd" });

/** A EUR price in minor units. */
export const eur = (amount: number): Money => ({ amount, currency: "eur" });

/** A GBP price in minor units. */
export const gbp = (amount: number): Money => ({ amount, currency: "gbp" });

export const grantIdFor = (idempotencyKey: string): string => `grant:${idempotencyKey}`;

export const trialIdFor = (subject: string, planId: string): string => `trial:${subject}:${planId}`;

export const featureIds = (entitlements: ReadonlyArray<EntitlementRef>): ReadonlyArray<string> =>
  entitlements.map((entitlement) => entitlement.feature);

export const planIncludes = (candidate: Plan, featureId: string): boolean =>
  candidate.entitlements.some((entitlement) => entitlement.feature === featureId);

/** True when a grant is usable at `now`, ignoring persistence. */
export const isGrantActive = (grant: Grant, now: number): boolean =>
  grant.status === "active" && (grant.expiresAt === undefined || grant.expiresAt > now);

/** True when a trial is usable at `now`, ignoring persistence. */
export const isTrialActive = (trial: Trial, now: number): boolean =>
  trial.endedAt === undefined && trial.expiresAt > now;

/** `remaining / day`, rounded down and clamped at zero. */
export const daysRemaining = (expiresAt: number, now: number): number =>
  Math.max(0, Math.floor((expiresAt - now) / 86_400_000));

/** A stable human label for a feature id when the catalog has no display name. */
export const humanizeFeatureId = (id: string): string =>
  id
    .split(/[-_]/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
