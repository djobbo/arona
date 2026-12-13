import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { evaluateFlag, flagBucket } from "../flag";
import {
  FeatureFlag,
  Percentage,
  tenantKeyOf,
  type FeatureFlag as FlagDefinition,
} from "../schema";

const keyOf = (externalId: string) =>
  tenantKeyOf({ platform: "discord", kind: "guild", externalId });

const rolloutFlag = (percentage: number): FlagDefinition => ({
  key: "checkout",
  enabled: true,
  rollout: { percentage },
  updatedAt: 0,
});

describe("flag evaluation properties", () => {
  it.effect.prop(
    "is deterministic for the same tenant, flag, and subject",
    [FeatureFlag, Schema.NonEmptyString, Schema.String],
    ([flag, tenant, subject]) =>
      Effect.sync(() => {
        const key = keyOf(tenant);
        expect(evaluateFlag(key, flag, subject)).toEqual(evaluateFlag(key, flag, subject));
      }),
  );

  it.effect.prop(
    "assigns every subject a bucket between 0 and 99",
    [Schema.NonEmptyString, Schema.NonEmptyString, Schema.String],
    ([tenant, flagKey, subject]) =>
      Effect.sync(() => {
        const bucket = flagBucket(keyOf(tenant), flagKey, subject);
        expect(bucket).toBeGreaterThanOrEqual(0);
        expect(bucket).toBeLessThan(100);
        expect(Number.isInteger(bucket)).toBe(true);
      }),
  );

  it.effect.prop(
    "keeps rollout membership monotonic in the percentage",
    [Percentage, Percentage, Schema.NonEmptyString, Schema.String],
    ([left, right, tenant, subject]) =>
      Effect.sync(() => {
        const key = keyOf(tenant);
        const low = evaluateFlag(key, rolloutFlag(Math.min(left, right)), subject);
        const high = evaluateFlag(key, rolloutFlag(Math.max(left, right)), subject);
        if (low.enabled) expect(high.enabled).toBe(true);
        expect(low.bucket).toBe(high.bucket);
      }),
  );

  it.effect.prop(
    "never enables at 0 percent and always enables at 100 percent",
    [Schema.NonEmptyString, Schema.String],
    ([tenant, subject]) =>
      Effect.sync(() => {
        const key = keyOf(tenant);
        expect(evaluateFlag(key, rolloutFlag(0), subject).enabled).toBe(false);
        expect(evaluateFlag(key, rolloutFlag(100), subject).enabled).toBe(true);
      }),
  );

  it.effect.prop(
    "lets an explicit deny win over an explicit allow",
    [FeatureFlag, Schema.NonEmptyString, Schema.NonEmptyString],
    ([flag, tenant, subject]) =>
      Effect.sync(() => {
        const decision = evaluateFlag(
          keyOf(tenant),
          { ...flag, enabled: true, allow: [subject], deny: [subject] },
          subject,
        );
        expect(decision).toEqual({ key: flag.key, enabled: false, reason: "deny" });
      }),
  );

  it.effect.prop(
    "is not affected by allow or deny entries for another subject",
    [FeatureFlag, Schema.NonEmptyString, Schema.NonEmptyString],
    ([flag, tenant, subject]) =>
      Effect.sync(() => {
        const key = keyOf(tenant);
        const other = `${subject}:other`;
        if (flag.allow?.includes(subject) === true || flag.deny?.includes(subject) === true) return;
        const modified = { ...flag, allow: [other], deny: [other] };
        expect(evaluateFlag(key, modified, subject)).toEqual(evaluateFlag(key, flag, subject));
      }),
  );
});
