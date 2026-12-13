import {
  daysRemaining,
  humanizeFeatureId,
  planIncludes,
  type Currency,
  type Feature,
  type Money,
  type PaywallContent,
  type PaywallFeature,
  type PaywallPlan,
  type Plan,
  type TrialReminder,
} from "./schema";

const currencySymbols: Record<Currency, string> = {
  usd: "$",
  eur: "€",
  gbp: "£",
};

/** Formats minor units for a paywall. Deterministic across locales. */
export const formatMoney = (money: Money): string =>
  `${currencySymbols[money.currency]}${(money.amount / 100).toFixed(2)}`;

export const intervalLabel = (plan: Plan): string => {
  switch (plan.interval) {
    case "month":
      return "per month";
    case "year":
      return "per year";
    case "one_time":
      return "one time";
  }
};

export interface PaywallOptions {
  readonly plans: ReadonlyArray<Plan>;
  readonly features?: ReadonlyArray<Feature>;
  /** The feature the subject tried to use. */
  readonly requiredFeature: string;
  readonly currentPlanId?: string;
  readonly recommendedPlanId?: string;
  readonly trial?: TrialReminder;
  readonly headline?: string;
  readonly body?: string;
  readonly footer?: string;
  readonly upgradeLabel?: string;
  readonly upgradeUrl?: string;
}

const sortedPlans = (plans: ReadonlyArray<Plan>): ReadonlyArray<Plan> =>
  [...plans].sort((left, right) => {
    const byAmount = left.price.amount - right.price.amount;
    return byAmount === 0 ? left.id.localeCompare(right.id) : byAmount;
  });

const featureName = (features: ReadonlyArray<Feature>, id: string): string =>
  features.find((candidate) => candidate.id === id)?.name ?? humanizeFeatureId(id);

const featureDescription = (features: ReadonlyArray<Feature>, id: string): string | undefined =>
  features.find((candidate) => candidate.id === id)?.description;

/**
 * Builds platform-neutral paywall content from a plan catalog.
 *
 * The recommended plan is highlighted; the required feature is always listed
 * even if the catalog is incomplete, so a paywall never hides what was denied.
 */
export const paywallContent = (options: PaywallOptions): PaywallContent => {
  const plans = sortedPlans(options.plans);
  const features = options.features ?? [];
  const featureIds = new Set<string>([options.requiredFeature]);
  for (const plan of plans) {
    for (const entitlement of plan.entitlements) featureIds.add(entitlement.feature);
  }

  const paywallFeatures: PaywallFeature[] = Array.from(featureIds)
    .sort((left, right) => left.localeCompare(right))
    .map((id) => {
      const description = featureDescription(features, id);
      return {
        id,
        name: featureName(features, id),
        includedIn: plans.filter((plan) => planIncludes(plan, id)).map((plan) => plan.id),
        required: id === options.requiredFeature,
        ...(description === undefined ? {} : { description }),
      };
    });

  const recommended = options.recommendedPlanId ?? plans.find((plan) => plan.price.amount > 0)?.id;

  const paywallPlans: PaywallPlan[] = plans.map((plan) => ({
    id: plan.id,
    name: plan.name,
    priceLabel: formatMoney(plan.price),
    intervalLabel: intervalLabel(plan),
    highlighted: plan.id === recommended,
    ...(plan.trialDays === undefined ? {} : { trialDays: plan.trialDays }),
  }));

  return {
    headline: options.headline ?? "Upgrade to continue",
    body:
      options.body ??
      `**${featureName(features, options.requiredFeature)}** is not included in your current plan.`,
    plans: paywallPlans,
    features: paywallFeatures,
    ...(options.currentPlanId === undefined ? {} : { currentPlanId: options.currentPlanId }),
    ...(recommended === undefined ? {} : { recommendedPlanId: recommended }),
    requiredFeature: options.requiredFeature,
    ...(options.trial === undefined ? {} : { trial: options.trial }),
    upgradeLabel: options.upgradeLabel ?? "Upgrade",
    ...(options.upgradeUrl === undefined ? {} : { upgradeUrl: options.upgradeUrl }),
    ...(options.footer === undefined ? {} : { footer: options.footer }),
  };
};

/** A reminder for an active or recently ended trial. */
export const trialReminder = (
  trial: {
    readonly planId: string;
    readonly expiresAt: number;
    readonly endedAt?: number | undefined;
  },
  now: number,
): TrialReminder => {
  const expired = trial.endedAt !== undefined || trial.expiresAt <= now;
  return {
    planId: trial.planId,
    endsAt: trial.expiresAt,
    daysRemaining: daysRemaining(trial.expiresAt, now),
    expired,
  };
};

export const trialLine = (trial: TrialReminder): string => {
  if (trial.expired) return "Your trial has ended. Upgrade to keep these features.";
  if (trial.daysRemaining <= 1) return "Your trial ends tomorrow. Upgrade to keep these features.";
  return `Your trial ends in ${trial.daysRemaining} days. Upgrade to keep these features.`;
};

/** One line per feature for a plan's comparison column. */
export const comparisonLines = (content: PaywallContent, planId: string): ReadonlyArray<string> =>
  content.features.map((feature) => {
    const included = feature.includedIn.includes(planId);
    return `${included ? "✅" : "➖"} ${feature.name}`;
  });

/** One line per plan with its price, used where a table would be too wide. */
export const planSummaryLines = (content: PaywallContent): ReadonlyArray<string> =>
  content.plans.map((plan) => {
    const recommended = plan.highlighted ? " — recommended" : "";
    const trial = plan.trialDays === undefined ? "" : ` • ${plan.trialDays}-day trial`;
    return `**${plan.name}** — ${plan.priceLabel} ${plan.intervalLabel}${trial}${recommended}`;
  });

export interface FeatureSlice {
  readonly features: ReadonlyArray<PaywallFeature>;
  readonly truncated: number;
}

/** Bounds a comparison so one interaction cannot allocate an unbounded message. */
export const limitFeatures = (
  features: ReadonlyArray<PaywallFeature>,
  max: number,
): FeatureSlice => ({
  features: features.slice(0, max),
  truncated: Math.max(0, features.length - max),
});
