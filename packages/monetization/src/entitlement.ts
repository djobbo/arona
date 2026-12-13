import { HashMap, Option } from "effect";
import { isGrantActive, isTrialActive, type Entitlement, type Grant, type Trial } from "./schema";

interface Candidate {
  readonly entitlement: Entitlement;
  /** `Number.POSITIVE_INFINITY` means "does not expire". */
  readonly expiresAt: number;
  readonly limit: number;
}

const candidateOf = (
  subject: string,
  expiresAt: number,
  entitlement: Omit<Entitlement, "subject" | "expiresAt">,
): Candidate => ({
  entitlement: {
    subject,
    ...entitlement,
    ...(Number.isFinite(expiresAt) ? { expiresAt } : {}),
  },
  expiresAt,
  limit: entitlement.limit ?? 0,
});

/** A later expiry wins; a tie prefers the larger allowance. */
const isBetter = (next: Candidate, current: Candidate | undefined): boolean =>
  current === undefined ||
  next.expiresAt > current.expiresAt ||
  (next.expiresAt === current.expiresAt && next.limit > current.limit);

/**
 * Projects grants and trials into one entitlement per feature.
 *
 * Expired and revoked rows are ignored here, so callers never need to filter.
 * The result is sorted by feature id for stable snapshots and tests.
 */
export const resolveEntitlements = (
  subject: string,
  grants: ReadonlyArray<Grant>,
  trials: ReadonlyArray<Trial>,
  now: number,
): ReadonlyArray<Entitlement> => {
  let best = HashMap.empty<string, Candidate>();

  for (const grant of grants) {
    if (!isGrantActive(grant, now)) continue;
    const expiresAt = grant.expiresAt ?? Number.POSITIVE_INFINITY;
    for (const ref of grant.entitlements) {
      const candidate = candidateOf(subject, expiresAt, {
        feature: ref.feature,
        ...(grant.planId === undefined ? {} : { planId: grant.planId }),
        source: grant.source,
        grantId: grant.id,
        ...(ref.limit === undefined ? {} : { limit: ref.limit }),
      });
      if (isBetter(candidate, Option.getOrUndefined(HashMap.get(best, ref.feature)))) {
        best = HashMap.set(best, ref.feature, candidate);
      }
    }
  }

  for (const trial of trials) {
    if (!isTrialActive(trial, now)) continue;
    for (const ref of trial.entitlements) {
      const candidate = candidateOf(subject, trial.expiresAt, {
        feature: ref.feature,
        planId: trial.planId,
        source: "trial",
        trialId: trial.id,
        ...(ref.limit === undefined ? {} : { limit: ref.limit }),
      });
      // A later expiry wins; if both are active the longer-lived row is the
      // safer answer. Trials therefore beat a grant that expires sooner.
      const current = Option.getOrUndefined(HashMap.get(best, ref.feature));
      if (current === undefined || isBetter(candidate, current)) {
        best = HashMap.set(best, ref.feature, candidate);
      }
    }
  }

  return Array.from(HashMap.values(best))
    .map((candidate) => candidate.entitlement)
    .sort((left, right) => left.feature.localeCompare(right.feature));
};

export const entitlementFor = (
  entitlements: ReadonlyArray<Entitlement>,
  feature: string,
): Entitlement | undefined => entitlements.find((entitlement) => entitlement.feature === feature);
