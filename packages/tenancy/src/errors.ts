import { CodedErrorFields } from "@arona/core";
import { Schema } from "effect";
import { TenantKey, TenantPlatform } from "./schema";

/**
 * Stable, machine-readable codes for tenancy failures.
 *
 * Codes are for logs, metrics, and API responses; tag names and messages stay
 * free to change. Pair every code with a {@link TenancyRepair} hint.
 */
export const TenancyErrorCode = {
  store: "tenancy/store",
  notFound: "tenancy/not-found",
  alreadyInstalled: "tenancy/already-installed",
  conflict: "tenancy/conflict",
  unresolved: "tenancy/unresolved",
  flagMissing: "tenancy/flag-missing",
  componentMissing: "tenancy/component-missing",
} as const;

export type TenancyErrorCode = (typeof TenancyErrorCode)[keyof typeof TenancyErrorCode];

/** What a caller should do next for each tenancy failure. */
export const TenancyRepair = {
  store: "Check the adapter connection and retry the operation.",
  notFound: "Install the tenant first, or verify the platform container id.",
  alreadyInstalled: "Reuse the installed tenant or uninstall it before reinstalling.",
  conflict:
    "Re-read the tenant and retry against the stored version; store mutations retry automatically.",
  unresolved: "Resolve a guild or workspace id; direct messages are not tenants.",
  flagMissing: "Define the flag for this tenant before evaluating it.",
  componentMissing: "Register the component for this tenant before dispatching to it.",
} as const;

/** An adapter could not complete an operation. */
export class TenancyStoreError extends Schema.TaggedError<
  TenancyStoreError,
  { readonly brand: unique symbol }
>()("TenancyStoreError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
  ...CodedErrorFields,
}) {}

/** No tenant is installed for the requested key. */
export class TenantNotFound extends Schema.TaggedError<
  TenantNotFound,
  { readonly brand: unique symbol }
>()("TenantNotFound", {
  key: TenantKey,
  ...CodedErrorFields,
}) {}

/** The tenant is already installed. */
export class TenantAlreadyInstalled extends Schema.TaggedError<
  TenantAlreadyInstalled,
  { readonly brand: unique symbol }
>()("TenantAlreadyInstalled", {
  key: TenantKey,
  ...CodedErrorFields,
}) {}

/** The caller's expected record version is not the stored version. */
export class TenancyVersionConflict extends Schema.TaggedError<
  TenancyVersionConflict,
  { readonly brand: unique symbol }
>()("TenancyVersionConflict", {
  key: TenantKey,
  expected: Schema.Int,
  actual: Schema.Int,
  ...CodedErrorFields,
}) {}

/** Why a platform context did not identify a tenant. */
export const TenantUnresolvedReason = Schema.Literals([
  "missing-id",
  "direct-message",
  "kind-mismatch",
]);
export type TenantUnresolvedReason = typeof TenantUnresolvedReason.Type;

/** A platform context cannot identify a tenant. */
export class TenantNotResolved extends Schema.TaggedError<
  TenantNotResolved,
  { readonly brand: unique symbol }
>()("TenantNotResolved", {
  platform: TenantPlatform,
  reason: TenantUnresolvedReason,
  ...CodedErrorFields,
}) {}

/** The tenant has no flag with that key. */
export class FlagNotFound extends Schema.TaggedError<
  FlagNotFound,
  { readonly brand: unique symbol }
>()("FlagNotFound", {
  key: TenantKey,
  flag: Schema.String,
  ...CodedErrorFields,
}) {}

/** The tenant has no component with that key. */
export class ComponentNotRegistered extends Schema.TaggedError<
  ComponentNotRegistered,
  { readonly brand: unique symbol }
>()("ComponentNotRegistered", {
  key: TenantKey,
  component: Schema.String,
  ...CodedErrorFields,
}) {}

/** Everything a tenancy operation can fail with. */
export type TenancyError =
  | TenancyStoreError
  | TenantNotFound
  | TenantAlreadyInstalled
  | TenancyVersionConflict
  | TenantNotResolved
  | FlagNotFound
  | ComponentNotRegistered;

/** Builds a store error with its code and repair hint. */
export const tenancyStoreError = (message: string, cause: unknown): TenancyStoreError =>
  new TenancyStoreError({
    message,
    cause,
    code: TenancyErrorCode.store,
    repair: TenancyRepair.store,
  });

/** Builds a not-found error. */
export const tenantNotFound = (key: TenantKey): TenantNotFound =>
  new TenantNotFound({
    key,
    code: TenancyErrorCode.notFound,
    repair: TenancyRepair.notFound,
  });

/** Builds an already-installed error. */
export const tenantAlreadyInstalled = (key: TenantKey): TenantAlreadyInstalled =>
  new TenantAlreadyInstalled({
    key,
    code: TenancyErrorCode.alreadyInstalled,
    repair: TenancyRepair.alreadyInstalled,
  });

/** Builds a compare-and-set conflict. */
export const tenancyVersionConflict = (
  key: TenantKey,
  expected: number,
  actual: number,
): TenancyVersionConflict =>
  new TenancyVersionConflict({
    key,
    expected,
    actual,
    code: TenancyErrorCode.conflict,
    repair: TenancyRepair.conflict,
  });

/** Builds an unresolved-context error. */
export const tenantNotResolved = (
  platform: TenantPlatform,
  reason: TenantUnresolvedReason,
): TenantNotResolved =>
  new TenantNotResolved({
    platform,
    reason,
    code: TenancyErrorCode.unresolved,
    repair: TenancyRepair.unresolved,
  });

/** Builds a missing-flag error. */
export const flagNotFound = (key: TenantKey, flag: string): FlagNotFound =>
  new FlagNotFound({
    key,
    flag,
    code: TenancyErrorCode.flagMissing,
    repair: TenancyRepair.flagMissing,
  });

/** Builds a missing-component error. */
export const componentNotRegistered = (
  key: TenantKey,
  component: string,
): ComponentNotRegistered =>
  new ComponentNotRegistered({
    key,
    component,
    code: TenancyErrorCode.componentMissing,
    repair: TenancyRepair.componentMissing,
  });
