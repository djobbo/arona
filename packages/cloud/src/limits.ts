import {
  DEFAULT_DEPLOYMENT_LIMIT,
  DEFAULT_USAGE_RECORD_LIMIT,
  MAX_DEPLOYMENT_LIMIT,
  MAX_USAGE_RECORD_LIMIT,
} from "./store";

/** Clamps a caller-supplied page size to `[1, max]`, defaulting when absent. */
export const clampPageLimit = (
  limit: number | undefined,
  fallback: number,
  maximum: number,
): number => {
  if (limit === undefined || !Number.isFinite(limit)) return fallback;
  return Math.min(maximum, Math.max(1, Math.trunc(limit)));
};

export const deploymentLimit = (limit: number | undefined): number =>
  clampPageLimit(limit, DEFAULT_DEPLOYMENT_LIMIT, MAX_DEPLOYMENT_LIMIT);

export const usageRecordLimit = (limit: number | undefined): number =>
  clampPageLimit(limit, DEFAULT_USAGE_RECORD_LIMIT, MAX_USAGE_RECORD_LIMIT);
