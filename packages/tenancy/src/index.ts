/**
 * `@arona/tenancy` is the multi-tenant toolkit for agencies and SaaS bots.
 *
 * It owns tenant identity, per-tenant config, flags, components, secret
 * references, audit history, and the isolated scope an interaction runs in.
 * Storage is one small adapter contract; the store, retries, and policy live
 * above it.
 */
export {
  DEFAULT_PAGE_LIMIT,
  MAX_PAGE_LIMIT,
  AuditAction,
  AuditRecord,
  ComponentEntry,
  ComponentInput,
  ConfigValue,
  FeatureFlag,
  FeatureFlagInput,
  FlagEvaluation,
  FlagReason,
  FlagRollout,
  Percentage,
  SecretProvider,
  SecretRef,
  Tenant,
  TenantAddress,
  TenantConfig,
  TenantKey,
  TenantKind,
  TenantPlatform,
  TenantRecord,
  pageLimit,
  tenantKeyAddress,
  tenantKeyOf,
  tenantKindFor,
  type AuditPage,
  type InstallTenantInput,
  type TenantMutationOptions,
  type TenantPage,
  type TenantPageOptions,
} from "./schema";

export {
  ComponentNotRegistered,
  FlagNotFound,
  TenantAlreadyInstalled,
  TenantNotFound,
  TenantNotResolved,
  TenantUnresolvedReason,
  TenancyErrorCode,
  TenancyRepair,
  TenancyStoreError,
  TenancyVersionConflict,
  componentNotRegistered,
  flagNotFound,
  tenancyStoreError,
  tenancyVersionConflict,
  tenantAlreadyInstalled,
  tenantNotFound,
  tenantNotResolved,
  type TenancyError,
} from "./errors";

export { evaluateFlag, flagBucket } from "./flag";

export {
  memoryAdapter,
  type TenantChange,
  type TenantRemoval,
  type TenancyAdapterShape,
} from "./adapter";

export {
  MemoryTenancy,
  TenantStore,
  makeTenantStore,
  tenantStoreLayer,
  type TenantStoreOptions,
  type TenantStoreShape,
} from "./store";

export { TenantScope, makeTenantScope, type TenantScopeShape } from "./scope";

export {
  TenantContext,
  TenantLayer,
  resolveDiscordTenant,
  resolveSlackTenant,
  resolveTenant,
  scopeOf,
  tenantFromDiscord,
  tenantFromSlack,
  tenantKeyFor,
  withTenant,
  type DiscordTenantInput,
  type SlackTenantInput,
} from "./resolver";
