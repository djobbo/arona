import { DateTime } from "effect";
import { describe, expect, it } from "@effect/vitest";
import {
  DiscordEntitlementType,
  syncDiscordEntitlements,
  type DiscordEntitlement,
  type DiscordPremiumConfig,
} from "./provider-discord";

const now = Date.UTC(2026, 0, 15, 12, 0, 0);
const iso = (millis: number): string => DateTime.formatIso(DateTime.makeUnsafe(millis));

const config: DiscordPremiumConfig = {
  applicationId: "app-1",
  skus: [
    {
      skuId: "sku-pro",
      planId: "pro",
      entitlements: [{ feature: "priority-support" }],
    },
  ],
};

const entitlement = (overrides: Partial<DiscordEntitlement> = {}): DiscordEntitlement => ({
  id: "ent-1",
  sku_id: "sku-pro",
  application_id: "app-1",
  user_id: "user-1",
  type: DiscordEntitlementType.premiumSubscription,
  deleted: false,
  starts_at: iso(now - 1000),
  ends_at: iso(now + 30 * 86_400_000),
  ...overrides,
});

describe("Discord Premium Apps mapping", () => {
  it("maps an active user entitlement to a provider grant", () => {
    const result = syncDiscordEntitlements(config, [entitlement()], now);
    expect(result.skipped).toHaveLength(0);
    expect(result.entitlements[0]).toMatchObject({
      subject: "user-1",
      planId: "pro",
      skuId: "sku-pro",
      status: "active",
      source: "premium_app",
      idempotencyKey: "discord:ent-1",
      entitlements: [{ feature: "priority-support" }],
    });
  });

  it("falls back to the guild subject for guild subscriptions", () => {
    const result = syncDiscordEntitlements(
      config,
      [entitlement({ user_id: undefined, guild_id: "guild-1" })],
      now,
    );
    expect(result.entitlements[0]?.subject).toBe("guild-1");
  });

  it("prefers the entitled guild over the purchaser's user id", () => {
    const result = syncDiscordEntitlements(
      config,
      [entitlement({ user_id: "purchaser", guild_id: "guild-1" })],
      now,
    );
    expect(result.entitlements[0]?.subject).toBe("guild-1");
  });

  it("treats a null end date as an active, indefinite entitlement", () => {
    const result = syncDiscordEntitlements(config, [entitlement({ ends_at: null })], now);
    expect(result.skipped).toHaveLength(0);
    expect(result.entitlements[0]?.status).toBe("active");
    expect(result.entitlements[0]?.expiresAt).toBeUndefined();
  });

  it("maps a deleted or ended entitlement to a revocation", () => {
    const deleted = syncDiscordEntitlements(config, [entitlement({ deleted: true })], now);
    expect(deleted.entitlements[0]?.status).toBe("revoked");

    const ended = syncDiscordEntitlements(config, [entitlement({ ends_at: iso(now - 1) })], now);
    expect(ended.entitlements[0]?.status).toBe("revoked");
  });

  it("reports skips instead of silently granting access", () => {
    const result = syncDiscordEntitlements(
      config,
      [
        entitlement({ id: "other-app", application_id: "app-2" }),
        entitlement({ id: "unknown-sku", sku_id: "sku-unknown" }),
        entitlement({ id: "no-subject", user_id: undefined, guild_id: undefined }),
        entitlement({ id: "bad-time", starts_at: "not-a-date" }),
      ],
      now,
    );
    expect(result.entitlements).toHaveLength(0);
    expect(result.skipped).toEqual([
      { id: "other-app", reason: "other-application" },
      { id: "unknown-sku", reason: "unknown-sku" },
      { id: "no-subject", reason: "missing-subject" },
      { id: "bad-time", reason: "invalid-timestamp" },
    ]);
  });
});
