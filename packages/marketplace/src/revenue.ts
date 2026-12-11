import { Effect, Option, Schema } from "effect";
import { invalidRevenueInput, type InvalidRevenueInput } from "./errors";
import type { Manifest, Pricing } from "./manifest";

/**
 * Revenue-share and payout metadata, computed as integers in minor units.
 *
 * The marketplace never talks to a payment provider. It answers the accounting
 * question a publisher dashboard displays: for `units` sold or billed, how much
 * is gross, what does processing cost, how much does the publisher earn, and how
 * much does the platform retain.
 */

export const RevenuePolicy = Schema.Struct({
  /** Processor cost charged on gross, in basis points. */
  processingFeeBps: Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: 2_000 }))),
});
export type RevenuePolicy = typeof RevenuePolicy.Type;

export const defaultRevenuePolicy: RevenuePolicy = { processingFeeBps: 290 };

export const RevenueRequest = Schema.Struct({
  /** Licenses sold, billing periods, or metered units. */
  units: Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 1, maximum: 1_000_000 }))),
  policy: Schema.optional(RevenuePolicy),
});
export type RevenueRequest = typeof RevenueRequest.Type;

export interface RevenueAmounts {
  readonly grossMinor: number;
  readonly processingFeeMinor: number;
  readonly netMinor: number;
  readonly publisherMinor: number;
  readonly platformMinor: number;
}

/**
 * Splits gross revenue.
 *
 * Processing rounds up and the publisher's share rounds down, so the platform
 * absorbs both remainders and `publisherMinor + platformMinor === netMinor`
 * always holds. Callers keep `amountMinor * units` below `Number.MAX_SAFE_INTEGER`
 * (the manifest and request schemas bound both factors).
 */
export const revenueAmounts = (
  pricing: Pricing,
  units: number,
  policy: RevenuePolicy,
): Option.Option<RevenueAmounts> => {
  if (!Number.isSafeInteger(units) || units < 1) return Option.none();
  const grossMinor = pricing.amountMinor * units;
  if (!Number.isSafeInteger(grossMinor)) return Option.none();
  const processingFeeMinor = Math.ceil((grossMinor * policy.processingFeeBps) / 10_000);
  const netMinor = grossMinor - processingFeeMinor;
  const publisherMinor = Math.floor((netMinor * pricing.revenueShareBps) / 10_000);
  const platformMinor = netMinor - publisherMinor;
  return Option.some({
    grossMinor,
    processingFeeMinor,
    netMinor,
    publisherMinor,
    platformMinor,
  });
};

export interface Payout {
  readonly name: string;
  readonly version: string;
  readonly kind: Manifest["kind"];
  readonly publisher: { readonly id: string; readonly name: string };
  readonly currency: string;
  readonly model: Pricing["model"];
  readonly units: number;
  readonly amounts: RevenueAmounts;
  readonly revenueShareBps: {
    readonly publisher: number;
    readonly platform: number;
  };
  readonly policy: RevenuePolicy;
  /** What a payout run would record. No provider call is made. */
  readonly payout: {
    readonly beneficiary: string;
    readonly amountMinor: number;
    readonly currency: string;
    readonly method: "manual-invoice";
    readonly cycle: "monthly";
    readonly note: string;
  };
}

/** Computes payout metadata for a release. */
export const calculateRevenue = (
  manifest: Manifest,
  request: RevenueRequest,
): Effect.Effect<Payout, InvalidRevenueInput> =>
  Schema.decodeEffect(RevenueRequest)(request).pipe(
    Effect.mapError((cause) => invalidRevenueInput(cause.message)),
    Effect.flatMap((decoded) => {
      const policy = decoded.policy ?? defaultRevenuePolicy;
      const amounts = revenueAmounts(manifest.pricing, decoded.units, policy);
      if (Option.isNone(amounts)) {
        return Effect.fail(invalidRevenueInput("Revenue amounts exceed safe integer arithmetic"));
      }
      return Effect.succeed(buildPayout(manifest, decoded.units, policy, amounts.value));
    }),
  );

const buildPayout = (
  manifest: Manifest,
  units: number,
  policy: RevenuePolicy,
  amounts: RevenueAmounts,
): Payout => ({
  name: manifest.name,
  version: manifest.version,
  kind: manifest.kind,
  publisher: { id: manifest.publisher.id, name: manifest.publisher.name },
  currency: manifest.pricing.currency,
  model: manifest.pricing.model,
  units,
  amounts,
  revenueShareBps: {
    publisher: manifest.pricing.revenueShareBps,
    platform: 10_000 - manifest.pricing.revenueShareBps,
  },
  policy,
  payout: {
    beneficiary: manifest.publisher.id,
    amountMinor: amounts.publisherMinor,
    currency: manifest.pricing.currency,
    method: "manual-invoice",
    cycle: "monthly",
    note: "Publisher share of net revenue after processing fees",
  },
});
