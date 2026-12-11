import { Schema } from "effect";
import { PaywallContent } from "./schema";

/** Stable, machine-readable codes shared by monetization failures. */
export const MonetizationErrorCode = {
  store: "monetization/store",
  grantConflict: "monetization/grant-conflict",
  trialConflict: "monetization/trial-conflict",
  provider: "monetization/provider",
  notEntitled: "monetization/not-entitled",
} as const;

export type MonetizationErrorCode =
  (typeof MonetizationErrorCode)[keyof typeof MonetizationErrorCode];

/** What a caller should do next, inspired by the core session errors. */
export const MonetizationRepair = {
  store: "Check the store connection and retry the operation.",
  grantConflict: "Use one idempotency key per provider subscription and subject pair.",
  trialConflict: "Use one trial per subject and plan, or end the existing trial first.",
  provider: "Check the provider credentials, payload, and SKU mapping.",
  notEntitled: "Show the paywall or upgrade the subject's plan.",
} as const;

/** Error fields shared by every public failure. */
export const CodedErrorFields = {
  code: Schema.optional(Schema.String),
  repair: Schema.optional(Schema.String),
} as const;

/** A store could not complete an operation. */
export class StoreError extends Schema.TaggedError<StoreError, { readonly brand: unique symbol }>()(
  "StoreError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
    ...CodedErrorFields,
  },
) {}

/** An idempotency key was reused for a different subject or grant. */
export class GrantConflict extends Schema.TaggedError<
  GrantConflict,
  { readonly brand: unique symbol }
>()("GrantConflict", {
  message: Schema.String,
  idempotencyKey: Schema.String,
  subject: Schema.String,
  existingSubject: Schema.String,
  ...CodedErrorFields,
}) {}

/** A subject already has a different trial for the same plan. */
export class TrialConflict extends Schema.TaggedError<
  TrialConflict,
  { readonly brand: unique symbol }
>()("TrialConflict", {
  message: Schema.String,
  subject: Schema.String,
  planId: Schema.String,
  ...CodedErrorFields,
}) {}

/** A billing provider rejected an operation or returned an unusable payload. */
export class BillingProviderError extends Schema.TaggedError<
  BillingProviderError,
  { readonly brand: unique symbol }
>()("BillingProviderError", {
  provider: Schema.String,
  operation: Schema.String,
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
  ...CodedErrorFields,
}) {}

/**
 * The typed denial returned by {@link requireEntitlement}.
 *
 * `paywall` is already populated, so a handler can render it without another
 * store read.
 */
export class EntitlementDenied extends Schema.TaggedError<
  EntitlementDenied,
  { readonly brand: unique symbol }
>()("EntitlementDenied", {
  message: Schema.String,
  subject: Schema.String,
  feature: Schema.String,
  reason: Schema.Literals(["missing", "expired", "trial-expired"]),
  requiredPlanId: Schema.optional(Schema.String),
  paywall: PaywallContent,
  ...CodedErrorFields,
}) {}
