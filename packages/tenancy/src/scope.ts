import { Context, Effect, Option, Predicate } from "effect";
import { componentNotRegistered, type ComponentNotRegistered } from "./errors";
import { evaluateFlag } from "./flag";
import type {
  ComponentEntry,
  ConfigValue,
  FeatureFlag,
  FlagEvaluation,
  SecretRef,
  Tenant,
  TenantConfig,
  TenantRecord,
} from "./schema";

/**
 * The isolated view of one tenant for one interaction.
 *
 * A scope is a snapshot: every read is synchronous and uses only this tenant's
 * record. No method accepts a tenant key, so code running inside a scope cannot
 * accidentally read another tenant's config, flag, component, or secret.
 * Re-enter `withTenant` to see newer values.
 */
export interface TenantScopeShape {
  readonly tenant: Tenant;
  /** The actor or tenant key the interaction was resolved for. */
  readonly subject: string;
  /** The tenant record version this snapshot came from. */
  readonly version: number;
  readonly config: TenantConfig;
  readonly flags: Readonly<Record<string, FeatureFlag>>;
  readonly components: Readonly<Record<string, ComponentEntry>>;
  readonly secrets: Readonly<Record<string, SecretRef>>;
  configValue(name: string): Option.Option<ConfigValue>;
  configString(name: string): Option.Option<string>;
  configBoolean(name: string): Option.Option<boolean>;
  configNumber(name: string): Option.Option<number>;
  /** Evaluates one of this tenant's flags for the scope's subject. */
  flag(name: string): Option.Option<FlagEvaluation>;
  component(name: string): Option.Option<ComponentEntry>;
  requireComponent(name: string): Effect.Effect<ComponentEntry, ComponentNotRegistered>;
  /** A pointer to a secret. Resolve the value through the provider. */
  secret(name: string): Option.Option<SecretRef>;
}

/** The tenant scope service, provided by `withTenant` or `TenantLayer`. */
export class TenantScope extends Context.Service<TenantScope, TenantScopeShape>()(
  "@arona/tenancy/TenantScope",
) {}

const narrow = <A extends ConfigValue>(
  value: ConfigValue | undefined,
  guard: (candidate: ConfigValue) => candidate is A,
): Option.Option<A> => (value === undefined || !guard(value) ? Option.none() : Option.some(value));

/** Builds the snapshot a scope serves. */
export const makeTenantScope = (record: TenantRecord, subject: string): TenantScopeShape => {
  const tenant = record.tenant;
  const configValue = (name: string): Option.Option<ConfigValue> => {
    const value = record.config[name];
    return value === undefined ? Option.none() : Option.some(value);
  };
  return {
    tenant,
    subject,
    version: record.version,
    config: record.config,
    flags: record.flags,
    components: record.components,
    secrets: record.secrets,
    configValue,
    configString: (name) => narrow(record.config[name], Predicate.isString),
    configBoolean: (name) => narrow(record.config[name], Predicate.isBoolean),
    configNumber: (name) => narrow(record.config[name], Predicate.isNumber),
    flag: (name) => {
      const definition = record.flags[name];
      return definition === undefined
        ? Option.none()
        : Option.some(evaluateFlag(tenant.key, definition, subject));
    },
    component: (name) => {
      const entry = record.components[name];
      return entry === undefined ? Option.none() : Option.some(entry);
    },
    requireComponent: (name) => {
      const entry = record.components[name];
      return entry === undefined
        ? Effect.fail(componentNotRegistered(tenant.key, name))
        : Effect.succeed(entry);
    },
    secret: (name) => {
      const ref = record.secrets[name];
      return ref === undefined ? Option.none() : Option.some(ref);
    },
  };
};
