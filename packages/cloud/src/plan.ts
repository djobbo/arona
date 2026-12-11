import { Schema } from "effect";
import { AppId, PlanId, UsageMetric, UsagePeriod, type UsageTotals } from "./domain";

/**
 * Plan catalog and billing math.
 *
 * This module is pure. It never calls a payment provider and never reads the
 * clock, so an integrator can preview an invoice or check a limit without a
 * Stripe key. A real billing worker records usage here, then posts the preview
 * to the provider of its choice.
 */

export const MetricAllowance = Schema.Struct({
  /** Units included in the base monthly price. */
  included: Schema.Int,
  /** Hard ceiling for the plan. `null` means no ceiling. */
  hardCap: Schema.NullOr(Schema.Int),
  /** Overage price in cents per 1,000 units. */
  overageCentsPerThousand: Schema.Int,
});
export type MetricAllowance = typeof MetricAllowance.Type;

export const Plan = Schema.Struct({
  id: PlanId,
  name: Schema.NonEmptyString,
  basePriceCents: Schema.Int,
  maxApps: Schema.Int,
  maxEnvironmentsPerApp: Schema.Int,
  allowances: Schema.Struct({
    monthlyActiveSessions: MetricAllowance,
    interactions: MetricAllowance,
    traces: MetricAllowance,
  }),
});
export type Plan = typeof Plan.Type;

const free: Plan = {
  id: "free",
  name: "Free",
  basePriceCents: 0,
  maxApps: 1,
  maxEnvironmentsPerApp: 2,
  allowances: {
    monthlyActiveSessions: {
      included: 100,
      hardCap: 100,
      overageCentsPerThousand: 0,
    },
    interactions: {
      included: 1_000,
      hardCap: 1_000,
      overageCentsPerThousand: 0,
    },
    traces: {
      included: 10_000,
      hardCap: 10_000,
      overageCentsPerThousand: 0,
    },
  },
};

const team: Plan = {
  id: "team",
  name: "Team",
  basePriceCents: 4_900,
  maxApps: 10,
  maxEnvironmentsPerApp: 20,
  allowances: {
    monthlyActiveSessions: {
      included: 5_000,
      hardCap: 25_000,
      overageCentsPerThousand: 200,
    },
    interactions: {
      included: 200_000,
      hardCap: 1_000_000,
      overageCentsPerThousand: 10,
    },
    traces: {
      included: 2_000_000,
      hardCap: 10_000_000,
      overageCentsPerThousand: 1,
    },
  },
};

const enterprise: Plan = {
  id: "enterprise",
  name: "Enterprise",
  basePriceCents: 49_900,
  maxApps: 100,
  maxEnvironmentsPerApp: 100,
  allowances: {
    monthlyActiveSessions: {
      included: 100_000,
      hardCap: null,
      overageCentsPerThousand: 100,
    },
    interactions: {
      included: 5_000_000,
      hardCap: null,
      overageCentsPerThousand: 5,
    },
    traces: {
      included: 50_000_000,
      hardCap: null,
      overageCentsPerThousand: 1,
    },
  },
};

export const PLAN_CATALOG: Record<PlanId, Plan> = { free, team, enterprise };

export const planFor = (id: PlanId): Plan => {
  switch (id) {
    case "free":
      return free;
    case "team":
      return team;
    case "enterprise":
      return enterprise;
  }
};

export const allowanceFor = (plan: Plan, metric: UsageMetric): MetricAllowance =>
  plan.allowances[metric];

export const overageUnits = (allowance: MetricAllowance, used: number): number =>
  Math.max(0, used - allowance.included);

/** Rounded up so a partial 1,000-unit block is never free. */
export const overageCents = (allowance: MetricAllowance, used: number): number =>
  Math.ceil((overageUnits(allowance, used) * allowance.overageCentsPerThousand) / 1_000);

export const InvoiceLine = Schema.Struct({
  metric: UsageMetric,
  included: Schema.Int,
  used: Schema.Int,
  overageUnits: Schema.Int,
  overageCents: Schema.Int,
  rateCentsPerThousand: Schema.Int,
});
export type InvoiceLine = typeof InvoiceLine.Type;

export const InvoicePreview = Schema.Struct({
  appId: AppId,
  period: UsagePeriod,
  plan: PlanId,
  basePriceCents: Schema.Int,
  lines: Schema.Array(InvoiceLine),
  totalCents: Schema.Int,
});
export type InvoicePreview = typeof InvoicePreview.Type;

export const invoiceLine = (
  allowance: MetricAllowance,
  used: number,
  metric: UsageMetric,
): InvoiceLine => ({
  metric,
  included: allowance.included,
  used,
  overageUnits: overageUnits(allowance, used),
  overageCents: overageCents(allowance, used),
  rateCentsPerThousand: allowance.overageCentsPerThousand,
});

/** Builds a provider-neutral invoice preview for one app and month. */
export const previewInvoice = (
  planId: PlanId,
  period: UsagePeriod,
  appId: AppId,
  totals: UsageTotals,
): InvoicePreview => {
  const plan = planFor(planId);
  const lines = [
    invoiceLine(
      plan.allowances.monthlyActiveSessions,
      totals.monthlyActiveSessions,
      "monthlyActiveSessions",
    ),
    invoiceLine(plan.allowances.interactions, totals.interactions, "interactions"),
    invoiceLine(plan.allowances.traces, totals.traces, "traces"),
  ];
  return {
    appId,
    period,
    plan: planId,
    basePriceCents: plan.basePriceCents,
    lines,
    totalCents: plan.basePriceCents + lines.reduce((sum, line) => sum + line.overageCents, 0),
  };
};

export const PlanCheck = Schema.Struct({
  allowed: Schema.Boolean,
  plan: PlanId,
  metric: UsageMetric,
  limit: Schema.NullOr(Schema.Int),
  current: Schema.Int,
  requested: Schema.Int,
});
export type PlanCheck = typeof PlanCheck.Type;

export const planCheck = (
  planId: PlanId,
  metric: UsageMetric,
  current: number,
  requested: number,
): PlanCheck => {
  const allowance = allowanceFor(planFor(planId), metric);
  return {
    allowed: allowance.hardCap === null || current + requested <= allowance.hardCap,
    plan: planId,
    metric,
    limit: allowance.hardCap,
    current,
    requested,
  };
};

/** The usage-based part of a plan, used for human-readable limit errors. */
export const usageLabel = (metric: UsageMetric): string => {
  switch (metric) {
    case "monthlyActiveSessions":
      return "monthly active sessions";
    case "interactions":
      return "interactions";
    case "traces":
      return "traces";
  }
};

export const ErrorCodes = {
  notFound: "cloud/not-found",
  conflict: "cloud/conflict",
  invalid: "cloud/invalid",
  planLimit: "cloud/plan-limit",
  store: "cloud/store",
  unauthorized: "cloud/unauthorized",
} as const;

/** Re-exported so plan consumers get a metric total without a second import. */
