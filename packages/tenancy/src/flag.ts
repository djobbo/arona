import type { FeatureFlag, FlagEvaluation, TenantKey } from "./schema";

/**
 * FNV-1a over UTF-16 code units, kept in the unsigned 32-bit range.
 *
 * A fixed, documented algorithm makes a rollout reproducible across processes:
 * the same tenant, flag, and subject always land in the same bucket, and a
 * rollout never reshuffles because a map iteration order changed.
 */
const fnv1a = (input: string): number => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash = Math.imul(hash ^ input.charCodeAt(index), 0x01000193) >>> 0;
  }
  return hash;
};

/** The stable 0..99 bucket for one subject of one tenant's flag. */
export const flagBucket = (tenant: TenantKey, flagKey: string, subject: string): number =>
  fnv1a(`${tenant}\u0000${flagKey}\u0000${subject}`) % 100;

/**
 * Evaluates a flag for one subject.
 *
 * The order is fixed: an explicit deny wins over an explicit allow, an
 * explicit allow wins over a disabled flag, a disabled flag wins over rollout,
 * and a rollout wins over the default.
 *
 * This function is pure: it reads no clock, no store, and no randomness, so
 * repeated evaluation and property tests are exact.
 */
export const evaluateFlag = (
  tenant: TenantKey,
  flag: FeatureFlag,
  subject: string,
): FlagEvaluation => {
  if (flag.deny?.includes(subject) === true) {
    return { key: flag.key, enabled: false, reason: "deny" };
  }
  if (flag.allow?.includes(subject) === true) {
    return { key: flag.key, enabled: true, reason: "allow" };
  }
  if (!flag.enabled) {
    return { key: flag.key, enabled: false, reason: "disabled" };
  }
  const rollout = flag.rollout;
  if (rollout !== undefined) {
    const bucket = flagBucket(tenant, flag.key, subject);
    return {
      key: flag.key,
      enabled: bucket < rollout.percentage,
      reason: "rollout",
      bucket,
    };
  }
  return { key: flag.key, enabled: true, reason: "default" };
};
