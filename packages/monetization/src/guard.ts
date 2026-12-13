import { DateTime, Effect, Option, Schema } from "effect";
import { EntitlementDenied, type StoreError } from "./errors";
import { Feature, type Entitlement, type Plan } from "./schema";
import { planIncludes } from "./schema";
import { EntitlementStore } from "./store";
import { paywallContent, trialReminder } from "./ui";

export const RequireEntitlementInput = Schema.Struct({
  subject: Schema.String,
  feature: Schema.String,
  /** Deterministic tests and replays can pass the instant explicitly. */
  now: Schema.optional(Schema.Finite),
  /** Display names for the paywall; missing ids fall back to a humanized id. */
  featureCatalog: Schema.optional(Schema.Array(Feature)),
  currentPlanId: Schema.optional(Schema.String),
  upgradeUrl: Schema.optional(Schema.String),
  headline: Schema.optional(Schema.String),
  body: Schema.optional(Schema.String),
  footer: Schema.optional(Schema.String),
});
export type RequireEntitlementInput = typeof RequireEntitlementInput.Type;

const nowOf = (input: RequireEntitlementInput): Effect.Effect<number> =>
  input.now === undefined
    ? Effect.map(DateTime.now, DateTime.toEpochMillis)
    : Effect.succeed(input.now);

const catalogOf = (input: RequireEntitlementInput): ReadonlyArray<Feature> =>
  input.featureCatalog ?? [];

const denied = (
  input: RequireEntitlementInput,
  now: number,
  reason: "missing" | "expired" | "trial-expired",
  plans: ReadonlyArray<Plan>,
  activeTrial: Option.Option<{
    readonly planId: string;
    readonly expiresAt: number;
    readonly endedAt?: number | undefined;
  }>,
): EntitlementDenied => {
  const candidates = plans.filter((plan) => planIncludes(plan, input.feature));
  const required = [...candidates].sort((left, right) => left.price.amount - right.price.amount)[0];
  const trial = Option.isNone(activeTrial)
    ? undefined
    : trialReminder(
        {
          planId: activeTrial.value.planId,
          expiresAt: activeTrial.value.expiresAt,
          ...(activeTrial.value.endedAt === undefined
            ? {}
            : { endedAt: activeTrial.value.endedAt }),
        },
        now,
      );

  return new EntitlementDenied({
    message: `Subject ${input.subject} is not entitled to ${input.feature}`,
    subject: input.subject,
    feature: input.feature,
    reason,
    ...(required === undefined ? {} : { requiredPlanId: required.id }),
    paywall: paywallContent({
      plans,
      ...(catalogOf(input).length === 0 ? {} : { features: catalogOf(input) }),
      requiredFeature: input.feature,
      ...(input.currentPlanId === undefined ? {} : { currentPlanId: input.currentPlanId }),
      ...(required === undefined ? {} : { recommendedPlanId: required.id }),
      ...(trial === undefined ? {} : { trial }),
      ...(input.upgradeUrl === undefined ? {} : { upgradeUrl: input.upgradeUrl }),
      ...(input.headline === undefined ? {} : { headline: input.headline }),
      ...(input.body === undefined ? {} : { body: input.body }),
      ...(input.footer === undefined ? {} : { footer: input.footer }),
    }),
    code: "monetization/not-entitled",
    repair: "Show the paywall or upgrade the subject's plan.",
  });
};

/**
 * Passes with an active entitlement or fails with a typed denial that already
 * contains renderable paywall content.
 *
 * ```ts
 * const access = yield* requireEntitlement({ subject, feature: "priority-support" })
 * // on failure: denial.paywall can be passed to DiscordPaywall or SlackPaywall
 * ```
 */
export const requireEntitlement = (
  input: RequireEntitlementInput,
): Effect.Effect<Entitlement, EntitlementDenied | StoreError, EntitlementStore> =>
  Effect.gen(function* () {
    const store = yield* EntitlementStore;
    const now = yield* nowOf(input);
    const entitlements = yield* store.entitlementsFor(input.subject, now);
    const found = entitlements.find((entitlement) => entitlement.feature === input.feature);
    if (found !== undefined) return found;

    const plans = yield* store.listPlans;
    const grants = yield* store.grantsFor(input.subject);
    const trials = yield* store.trialsFor(input.subject);

    const expiredGrant = grants.find(
      (grant) =>
        grant.entitlements.some((entitlement) => entitlement.feature === input.feature) &&
        (grant.status === "expired" ||
          (grant.status === "active" && grant.expiresAt !== undefined && grant.expiresAt <= now)),
    );
    const endedTrial = trials.find(
      (trial) =>
        trial.entitlements.some((entitlement) => entitlement.feature === input.feature) &&
        (trial.endedAt !== undefined || trial.expiresAt <= now),
    );
    const activeTrial = trials.find(
      (trial) => trial.endedAt === undefined && trial.expiresAt > now,
    );

    const reason =
      expiredGrant !== undefined
        ? "expired"
        : endedTrial !== undefined
          ? "trial-expired"
          : "missing";
    const reminder =
      activeTrial !== undefined
        ? Option.some({
            planId: activeTrial.planId,
            expiresAt: activeTrial.expiresAt,
            ...(activeTrial.endedAt === undefined ? {} : { endedAt: activeTrial.endedAt }),
          })
        : endedTrial !== undefined
          ? Option.some({
              planId: endedTrial.planId,
              expiresAt: endedTrial.expiresAt,
              ...(endedTrial.endedAt === undefined ? {} : { endedAt: endedTrial.endedAt }),
            })
          : Option.none();

    return yield* denied(input, now, reason, plans, reminder);
  });

/** A non-failing check for views that branch on access. */
export const checkEntitlement = (
  subject: string,
  feature: string,
  now: number,
): Effect.Effect<Option.Option<Entitlement>, StoreError, EntitlementStore> =>
  Effect.gen(function* () {
    const store = yield* EntitlementStore;
    const entitlements = yield* store.entitlementsFor(subject, now);
    return Option.fromUndefinedOr(
      entitlements.find((entitlement) => entitlement.feature === feature),
    );
  });

/** A denial's paywall content, ready for either platform renderer. */
export const denialPaywall = (denial: EntitlementDenied) => denial.paywall;
