import { Effect, Exit, Option } from "effect";
import fc from "fast-check";
import { describe, expect, it } from "@effect/vitest";
import type { Pricing } from "./manifest";
import {
  calculateRevenue,
  defaultRevenuePolicy,
  revenueAmounts,
  type RevenuePolicy,
} from "./revenue";
import { makeManifest } from "./testing/fixtures";

const pricing = (overrides: Partial<Pricing> = {}): Pricing => ({
  model: "one-time",
  currency: "USD",
  amountMinor: 1200,
  revenueShareBps: 8000,
  ...overrides,
});

const amounts = (price: Pricing, units: number, policy: RevenuePolicy) => {
  const result = revenueAmounts(price, units, policy);
  if (Option.isNone(result)) throw new Error("Expected valid revenue input");
  return result.value;
};

const noFees: RevenuePolicy = { processingFeeBps: 0 };

describe("revenue math", () => {
  it("splits gross revenue and routes the rounding remainder to the platform", () => {
    const split = amounts(pricing({ amountMinor: 101, revenueShareBps: 3333 }), 1, noFees);
    expect(split.grossMinor).toBe(101);
    expect(split.processingFeeMinor).toBe(0);
    expect(split.netMinor).toBe(101);
    expect(split.publisherMinor).toBe(33);
    expect(split.platformMinor).toBe(68);
    expect(split.publisherMinor + split.platformMinor).toBe(split.netMinor);
  });

  it("charges processing on gross and shares net", () => {
    const split = amounts(pricing({ amountMinor: 1000, revenueShareBps: 8000 }), 3, {
      processingFeeBps: 290,
    });
    expect(split.grossMinor).toBe(3000);
    expect(split.processingFeeMinor).toBe(87);
    expect(split.netMinor).toBe(2913);
    expect(split.publisherMinor).toBe(2330);
    expect(split.platformMinor).toBe(583);
  });

  it("keeps a free package at zero", () => {
    const split = amounts(pricing({ model: "free", amountMinor: 0 }), 10, defaultRevenuePolicy);
    expect(split).toEqual({
      grossMinor: 0,
      processingFeeMinor: 0,
      netMinor: 0,
      publisherMinor: 0,
      platformMinor: 0,
    });
  });

  it("rejects non-positive or unsafe unit counts", () => {
    expect(Option.isNone(revenueAmounts(pricing(), 0, noFees))).toBe(true);
    expect(Option.isNone(revenueAmounts(pricing(), -1, noFees))).toBe(true);
    expect(Option.isNone(revenueAmounts(pricing(), 1.5, noFees))).toBe(true);
  });

  it("treats a 0% publisher share as platform revenue", () => {
    const split = amounts(pricing({ revenueShareBps: 0 }), 1, noFees);
    expect(split.publisherMinor).toBe(0);
    expect(split.platformMinor).toBe(split.netMinor);
  });

  it("treats a 100% publisher share as publisher revenue", () => {
    const split = amounts(pricing({ revenueShareBps: 10_000 }), 1, noFees);
    expect(split.publisherMinor).toBe(split.netMinor);
    expect(split.platformMinor).toBe(0);
  });

  it("conserves every minor unit for generated inputs", () => {
    const generated = fc.record({
      amountMinor: fc.integer({ min: 0, max: 100_000 }),
      revenueShareBps: fc.integer({ min: 0, max: 10_000 }),
      processingFeeBps: fc.integer({ min: 0, max: 2_000 }),
      units: fc.integer({ min: 1, max: 1_000 }),
    });
    fc.assert(
      fc.property(generated, ({ amountMinor, revenueShareBps, processingFeeBps, units }) => {
        const price = pricing({ amountMinor, revenueShareBps });
        const split = amounts(price, units, { processingFeeBps });
        expect(split.grossMinor).toBe(amountMinor * units);
        expect(split.netMinor + split.processingFeeMinor).toBe(split.grossMinor);
        expect(split.publisherMinor + split.platformMinor).toBe(split.netMinor);
        expect(split.publisherMinor).toBeGreaterThanOrEqual(0);
        expect(split.platformMinor).toBeGreaterThanOrEqual(0);
        expect(split.processingFeeMinor).toBeGreaterThanOrEqual(0);
        expect(split.processingFeeMinor).toBeLessThanOrEqual(split.grossMinor);
      }),
    );
  });
});

describe("payout metadata", () => {
  it("describes the beneficiary and settlement without calling a provider", () => {
    const manifest = makeManifest({
      publisher: { id: "olaf", name: "Olaf" },
      pricing: {
        model: "subscription",
        currency: "EUR",
        amountMinor: 2500,
        interval: "month",
        revenueShareBps: 7500,
      },
    });
    const payout = Effect.runSync(calculateRevenue(manifest, { units: 4 }));
    expect(payout.currency).toBe("EUR");
    expect(payout.model).toBe("subscription");
    expect(payout.units).toBe(4);
    expect(payout.revenueShareBps).toEqual({ publisher: 7500, platform: 2500 });
    expect(payout.payout).toEqual({
      beneficiary: "olaf",
      amountMinor: payout.amounts.publisherMinor,
      currency: "EUR",
      method: "manual-invoice",
      cycle: "monthly",
      note: "Publisher share of net revenue after processing fees",
    });
  });

  it("rejects an invalid request", () => {
    const manifest = makeManifest();
    const exit = Effect.runSync(Effect.exit(calculateRevenue(manifest, { units: 0 })));
    expect(Exit.isFailure(exit)).toBe(true);
  });
});
