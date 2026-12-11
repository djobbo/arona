import { Effect, Schema } from "effect";
import { DataClass } from "./data-classification.ts";

/**
 * Data residency policy.
 *
 * The policy is a declaration and a check. It does not move data: the storage
 * layer must use the returned region and reject writes that violate the
 * policy.
 */

export class ResidencyPolicy extends Schema.Class<
  ResidencyPolicy,
  { readonly brand: unique symbol }
>("ResidencyPolicy")({
  /** Regions the organisation permits. Region ids are deployment-defined. */
  allowedRegions: Schema.NonEmptyArray(Schema.NonEmptyString),
  /** Region used when a caller does not choose one. */
  defaultRegion: Schema.NonEmptyString,
  /** Whether replicas may cross a region boundary. */
  allowCrossRegionReplication: Schema.Boolean,
}) {}

/** One data class and the region chosen for it. */
export class Placement extends Schema.Class<Placement, { readonly brand: unique symbol }>(
  "Placement",
)({
  dataClass: DataClass,
  region: Schema.NonEmptyString,
}) {}

export class ResidencyViolation extends Schema.TaggedError<
  ResidencyViolation,
  { readonly brand: unique symbol }
>()("ResidencyViolation", {
  message: Schema.String,
  code: Schema.Literals(["region_not_allowed", "default_region_not_allowed"]),
  region: Schema.String,
}) {}

/** Whether a region is allowed by the policy. */
export const allowsRegion = (policy: ResidencyPolicy, region: string): boolean =>
  policy.allowedRegions.includes(region);

/** Whether a replica may cross from one region to another. */
export const allowsReplication = (policy: ResidencyPolicy, from: string, to: string): boolean =>
  from === to ||
  (allowsRegion(policy, from) && allowsRegion(policy, to) && policy.allowCrossRegionReplication);

/** Checks a chosen region, failing closed when it is not allowed. */
export const checkRegion = (
  policy: ResidencyPolicy,
  region: string,
): Effect.Effect<void, ResidencyViolation> =>
  allowsRegion(policy, region)
    ? Effect.void
    : Effect.fail(
        new ResidencyViolation({
          message: `Region ${region} is not allowed by the residency policy.`,
          code: "region_not_allowed",
          region,
        }),
      );

/** The region a caller should use when none was supplied. */
export const regionFor = (
  policy: ResidencyPolicy,
  requested: string | undefined,
): Effect.Effect<string, ResidencyViolation> => {
  const region = requested ?? policy.defaultRegion;
  return allowsRegion(policy, region)
    ? Effect.succeed(region)
    : Effect.fail(
        new ResidencyViolation({
          message: `Region ${region} is not allowed by the residency policy.`,
          code: "region_not_allowed",
          region,
        }),
      );
};

/** Checks the policy itself before serving traffic with it. */
export const validateResidencyPolicy = (
  policy: ResidencyPolicy,
): Effect.Effect<void, ResidencyViolation> =>
  allowsRegion(policy, policy.defaultRegion)
    ? Effect.void
    : Effect.fail(
        new ResidencyViolation({
          message: `Default region ${policy.defaultRegion} is not in allowedRegions.`,
          code: "default_region_not_allowed",
          region: policy.defaultRegion,
        }),
      );

/** Checks one placement against the policy. */
export const checkPlacement = (
  policy: ResidencyPolicy,
  placement: Placement,
): Effect.Effect<void, ResidencyViolation> => checkRegion(policy, placement.region);
