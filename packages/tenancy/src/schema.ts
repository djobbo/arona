import { Schema } from "effect";

/**
 * The chat platform a tenant belongs to.
 *
 * A tenant is one container: a Discord guild or a Slack workspace. Direct
 * messages are not tenants, so a bot never resolves configuration from a DM.
 */
export const TenantPlatform = Schema.Literals(["discord", "slack"]);
export type TenantPlatform = typeof TenantPlatform.Type;

/** The kind of container a tenant owns on its platform. */
export const TenantKind = Schema.Literals(["guild", "workspace"]);
export type TenantKind = typeof TenantKind.Type;

/**
 * The canonical, opaque tenant id.
 *
 * Keys are `<platform>:<kind>:<externalId>` so one string identifies a tenant
 * across stores, queues, and audit logs without a lookup.
 */
export const TenantKey = Schema.String.pipe(Schema.brand("@arona/tenancy/TenantKey"));
export type TenantKey = typeof TenantKey.Type;

/** The platform-specific parts a tenant key is built from. */
export const TenantAddress = Schema.Struct({
  platform: TenantPlatform,
  kind: TenantKind,
  externalId: Schema.NonEmptyString,
});
export type TenantAddress = typeof TenantAddress.Type;

/** The kind a platform's tenant must have. */
export const tenantKindFor = (platform: TenantPlatform): TenantKind =>
  platform === "discord" ? "guild" : "workspace";

/** Builds the canonical key for a platform container. */
export const tenantKeyOf = (address: TenantAddress): TenantKey =>
  Schema.decodeSync(TenantKey)(
    `${address.platform}:${address.kind}:${address.externalId.trim()}`,
  );

/** Splits a key back into its address, or `undefined` for a foreign string. */
export const tenantKeyAddress = (key: string): TenantAddress | undefined => {
  const separator = key.indexOf(":");
  const second = key.indexOf(":", separator + 1);
  if (separator < 0 || second < 0) return undefined;
  const platform = key.slice(0, separator);
  const kind = key.slice(separator + 1, second);
  const externalId = key.slice(second + 1);
  const candidate = { platform, kind, externalId };
  return Schema.is(TenantAddress)(candidate) ? candidate : undefined;
};

/**
 * One installed tenant.
 *
 * `name` is display metadata only. Everything authorization-sensitive comes
 * from `key`, which a caller cannot forge from another tenant's context.
 */
export const Tenant = Schema.Struct({
  key: TenantKey,
  platform: TenantPlatform,
  kind: TenantKind,
  externalId: Schema.NonEmptyString,
  name: Schema.optional(Schema.String),
  installedAt: Schema.Finite,
});
export type Tenant = typeof Tenant.Type;

/** A scalar configuration value. Nested configuration uses dotted keys. */
export const ConfigValue = Schema.Union([Schema.String, Schema.Finite, Schema.Boolean]);
export type ConfigValue = typeof ConfigValue.Type;

/** Per-tenant configuration, addressed by flat or dotted keys. */
export const TenantConfig = Schema.Record(Schema.String, ConfigValue);
export type TenantConfig = typeof TenantConfig.Type;

/** A rollout percentage from 0 to 100. */
export const Percentage = Schema.Int.pipe(
  Schema.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
);

/** A deterministic percentage rollout for one flag. */
export const FlagRollout = Schema.Struct({
  percentage: Percentage,
});
export type FlagRollout = typeof FlagRollout.Type;

/**
 * The writable part of a flag.
 *
 * `allow` and `deny` entries are subject tokens: actor ids such as
 * `user:123`, or another tenant key. `deny` wins over `allow`.
 */
export const FeatureFlagInput = Schema.Struct({
  key: Schema.NonEmptyString,
  enabled: Schema.Boolean,
  allow: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  deny: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  rollout: Schema.optional(FlagRollout),
});
export type FeatureFlagInput = typeof FeatureFlagInput.Type;

/** A stored flag definition. The store stamps `updatedAt`. */
export const FeatureFlag = Schema.Struct({
  key: Schema.NonEmptyString,
  enabled: Schema.Boolean,
  allow: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  deny: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  rollout: Schema.optional(FlagRollout),
  updatedAt: Schema.Finite,
});
export type FeatureFlag = typeof FeatureFlag.Type;

/** Why a flag evaluated the way it did. */
export const FlagReason = Schema.Literals(["default", "allow", "deny", "disabled", "rollout"]);
export type FlagReason = typeof FlagReason.Type;

/** The deterministic result of evaluating a flag for one subject. */
export const FlagEvaluation = Schema.Struct({
  key: Schema.NonEmptyString,
  enabled: Schema.Boolean,
  reason: FlagReason,
  /** The rollout bucket, present only for a rollout decision. */
  bucket: Schema.optional(Schema.Int),
});
export type FlagEvaluation = typeof FlagEvaluation.Type;

/**
 * The writable part of a tenant component registration.
 *
 * The store keeps which component keys a tenant may use, not component code.
 * Application code registers the key and resolves the implementation.
 */
export const ComponentInput = Schema.Struct({
  version: Schema.optional(Schema.NonEmptyString),
  enabled: Schema.optional(Schema.Boolean),
});
export type ComponentInput = typeof ComponentInput.Type;

/** A stored per-tenant component registration. */
export const ComponentEntry = Schema.Struct({
  version: Schema.optional(Schema.NonEmptyString),
  enabled: Schema.Boolean,
  registeredAt: Schema.Finite,
});
export type ComponentEntry = typeof ComponentEntry.Type;

/**
 * Where a secret lives.
 *
 * Tenancy stores references only. A raw secret value passed to the schema is
 * dropped by decoding, so the store cannot persist one.
 */
export const SecretProvider = Schema.Literals([
  "env",
  "vault",
  "aws-secrets-manager",
  "cloudflare",
]);
export type SecretProvider = typeof SecretProvider.Type;

/** A pointer to a secret in an external provider. Never the secret itself. */
export const SecretRef = Schema.Struct({
  provider: SecretProvider,
  name: Schema.NonEmptyString,
  path: Schema.optional(Schema.NonEmptyString),
});
export type SecretRef = typeof SecretRef.Type;

/** The mutations the audit log records. */
export const AuditAction = Schema.Literals([
  "tenant.installed",
  "tenant.uninstalled",
  "config.updated",
  "config.removed",
  "flag.updated",
  "flag.removed",
  "component.registered",
  "component.removed",
  "secret.attached",
  "secret.detached",
]);
export type AuditAction = typeof AuditAction.Type;

/** One append-only audit entry. Entries carry names, never values. */
export const AuditRecord = Schema.Struct({
  tenant: TenantKey,
  action: AuditAction,
  /** Who made the change, when the caller supplied an actor. */
  actor: Schema.optional(Schema.NonEmptyString),
  at: Schema.Finite,
  /** The tenant record version produced by the change. */
  version: Schema.Int,
  /** The config keys, flag keys, component keys, or secret names changed. */
  keys: Schema.optional(Schema.Array(Schema.String)),
});
export type AuditRecord = typeof AuditRecord.Type;

/**
 * The complete stored state of one tenant.
 *
 * `version` is the compare-and-set token adapters use. Every successful
 * mutation increments it by one.
 */
export const TenantRecord = Schema.Struct({
  tenant: Tenant,
  version: Schema.Int,
  config: TenantConfig,
  flags: Schema.Record(Schema.String, FeatureFlag),
  components: Schema.Record(Schema.String, ComponentEntry),
  secrets: Schema.Record(Schema.String, SecretRef),
  updatedAt: Schema.Finite,
});
export type TenantRecord = typeof TenantRecord.Type;

/** Default rows returned by a bounded listing. */
export const DEFAULT_PAGE_LIMIT = 50;
/** Hard cap so one page never materializes the whole store. */
export const MAX_PAGE_LIMIT = 500;

/** Clamps an untrusted page limit before it reaches an adapter. */
export const pageLimit = (limit: number | undefined): number => {
  const requested =
    limit === undefined || !Number.isFinite(limit) ? DEFAULT_PAGE_LIMIT : Math.trunc(limit);
  return Math.min(MAX_PAGE_LIMIT, Math.max(1, requested));
};

/** A bounded tenant or audit read. Cursors are opaque to callers. */
export interface TenantPageOptions {
  /** Maximum rows in this page. Clamped to 1..500. Defaults to 50. */
  readonly limit?: number | undefined;
  /** The cursor returned by the previous page, passed back unchanged. */
  readonly cursor?: string | undefined;
}

/** One page of tenant records, ordered by key. */
export interface TenantPage {
  readonly tenants: ReadonlyArray<TenantRecord>;
  /** Present when another page may exist. */
  readonly cursor?: string | undefined;
}

/** One page of audit entries, oldest first. */
export interface AuditPage {
  readonly entries: ReadonlyArray<AuditRecord>;
  /** Present when another page may exist. */
  readonly cursor?: string | undefined;
}

/** Everything `install` needs to create a tenant. */
export interface InstallTenantInput {
  readonly platform: TenantPlatform;
  readonly kind: TenantKind;
  readonly externalId: string;
  readonly name?: string | undefined;
  readonly config?: TenantConfig | undefined;
  readonly flags?: Readonly<Record<string, FeatureFlag>> | undefined;
  readonly components?: Readonly<Record<string, ComponentEntry>> | undefined;
  readonly secrets?: Readonly<Record<string, SecretRef>> | undefined;
  /** Recorded on the install audit entry. */
  readonly actor?: string | undefined;
}

/** Options a store mutation accepts. */
export interface TenantMutationOptions {
  /** Recorded on the audit entry. */
  readonly actor?: string | undefined;
}
