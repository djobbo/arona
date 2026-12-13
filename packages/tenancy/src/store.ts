import { Context, DateTime, Effect, Layer, Option, Result, Schema } from "effect";
import { memoryAdapter, type TenancyAdapterShape } from "./adapter";
import {
  flagNotFound,
  tenantAlreadyInstalled,
  tenantNotFound,
  tenantNotResolved,
  tenancyStoreError,
  type FlagNotFound,
  type TenancyStoreError,
  type TenancyVersionConflict,
  type TenantAlreadyInstalled,
  type TenantNotFound,
  type TenantNotResolved,
} from "./errors";
import { evaluateFlag as evaluateFlagValue } from "./flag";
import {
  ConfigValue,
  FeatureFlag,
  FeatureFlagInput,
  ComponentEntry,
  ComponentInput,
  SecretRef,
  TenantConfig,
  tenantKeyOf,
  tenantKindFor,
  type AuditAction,
  type AuditPage,
  type AuditRecord,
  type FlagEvaluation,
  type InstallTenantInput,
  type Tenant,
  type TenantKey,
  type TenantMutationOptions,
  type TenantPage,
  type TenantPageOptions,
  type TenantRecord,
} from "./schema";

/**
 * The tenant data plane and admin plane.
 *
 * Data-plane reads (`get`, `evaluateFlag`, listings) are keyed by tenant. The
 * per-interaction scope is created by `withTenant`/`TenantLayer`, which never
 * lets a caller choose another tenant's key.
 */
export interface TenantStoreShape {
  /** The backing adapter's name, for diagnostics. */
  readonly adapter: string;
  /** Installs a tenant with initial config, flags, components, and secret refs. */
  install(
    input: InstallTenantInput,
  ): Effect.Effect<TenantRecord, TenancyStoreError | TenantAlreadyInstalled | TenantNotResolved>;
  get(key: TenantKey): Effect.Effect<Option.Option<TenantRecord>, TenancyStoreError>;
  /** One bounded page of installed tenants, ordered by key. */
  list(options?: TenantPageOptions): Effect.Effect<TenantPage, TenancyStoreError>;
  /**
   * Removes the tenant record and its config, flags, components, and secret
   * refs. The audit log is retained. Unknown tenants fail with `TenantNotFound`.
   */
  uninstall(
    key: TenantKey,
    options?: TenantMutationOptions,
  ): Effect.Effect<void, TenancyStoreError | TenantNotFound | TenancyVersionConflict>;
  setConfigValue(
    key: TenantKey,
    name: string,
    value: ConfigValue,
    options?: TenantMutationOptions,
  ): Effect.Effect<TenantRecord, TenancyStoreError | TenantNotFound | TenancyVersionConflict>;
  removeConfigValue(
    key: TenantKey,
    name: string,
    options?: TenantMutationOptions,
  ): Effect.Effect<TenantRecord, TenancyStoreError | TenantNotFound | TenancyVersionConflict>;
  setFlag(
    key: TenantKey,
    flag: FeatureFlagInput,
    options?: TenantMutationOptions,
  ): Effect.Effect<TenantRecord, TenancyStoreError | TenantNotFound | TenancyVersionConflict>;
  removeFlag(
    key: TenantKey,
    flag: string,
    options?: TenantMutationOptions,
  ): Effect.Effect<TenantRecord, TenancyStoreError | TenantNotFound | TenancyVersionConflict>;
  registerComponent(
    key: TenantKey,
    component: string,
    input?: ComponentInput,
    options?: TenantMutationOptions,
  ): Effect.Effect<TenantRecord, TenancyStoreError | TenantNotFound | TenancyVersionConflict>;
  unregisterComponent(
    key: TenantKey,
    component: string,
    options?: TenantMutationOptions,
  ): Effect.Effect<TenantRecord, TenancyStoreError | TenantNotFound | TenancyVersionConflict>;
  attachSecret(
    key: TenantKey,
    name: string,
    ref: SecretRef,
    options?: TenantMutationOptions,
  ): Effect.Effect<TenantRecord, TenancyStoreError | TenantNotFound | TenancyVersionConflict>;
  detachSecret(
    key: TenantKey,
    name: string,
    options?: TenantMutationOptions,
  ): Effect.Effect<TenantRecord, TenancyStoreError | TenantNotFound | TenancyVersionConflict>;
  /**
   * Evaluates one stored flag for a subject. `subject` defaults to the tenant
   * key, which makes a tenant-wide flag deterministic without an actor.
   */
  evaluateFlag(
    key: TenantKey,
    flag: string,
    subject?: string,
  ): Effect.Effect<FlagEvaluation, TenancyStoreError | TenantNotFound | FlagNotFound>;
  /** One bounded page of a tenant's audit history, oldest first. */
  audit(key: TenantKey, options?: TenantPageOptions): Effect.Effect<AuditPage, TenancyStoreError>;
}

/** The tenant store service. */
export class TenantStore extends Context.Service<TenantStore, TenantStoreShape>()(
  "@arona/tenancy/TenantStore",
) {}

/** Store construction options. */
export interface TenantStoreOptions {
  /** Injected clock for deterministic tests. Defaults to `DateTime.nowUnsafe`. */
  readonly clock?: (() => number) | undefined;
  /**
   * Total attempts for one mutation when another writer wins the
   * compare-and-set. Defaults to 8.
   */
  readonly attempts?: number | undefined;
}

interface NextState {
  readonly config: TenantConfig;
  readonly flags: Readonly<Record<string, FeatureFlag>>;
  readonly components: Readonly<Record<string, ComponentEntry>>;
  readonly secrets: Readonly<Record<string, SecretRef>>;
}

interface AuditDraft {
  readonly action: AuditAction;
  readonly keys?: ReadonlyArray<string> | undefined;
}

interface Mutation {
  /** Omit to report `current` without writing. */
  readonly state?: NextState | undefined;
  readonly audit?: AuditDraft | undefined;
}

const nowMillis = (): number => DateTime.toEpochMillis(DateTime.nowUnsafe());

/** Names that would mutate an object's prototype instead of creating a key. */
const reservedKeys = new Set(["__proto__", "constructor", "prototype"]);

const reservedIn = (record: Readonly<Record<string, unknown>> | undefined): string | undefined =>
  record === undefined ? undefined : Object.keys(record).find((name) => reservedKeys.has(name));

const invalidInput = (message: string, cause?: unknown): TenancyStoreError =>
  tenancyStoreError(message, cause);

const decodeOrFail = <A>(
  schema: Schema.Codec<A>,
  value: unknown,
  label: string,
): Effect.Effect<A, TenancyStoreError> =>
  Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError((cause) => invalidInput(`${label} did not decode`, cause)),
  );

const stateOf = (record: TenantRecord): NextState => ({
  config: record.config,
  flags: record.flags,
  components: record.components,
  secrets: record.secrets,
});

const auditRecord = (
  tenant: TenantKey,
  draft: AuditDraft,
  actor: string | undefined,
  at: number,
  version: number,
): AuditRecord => ({
  tenant,
  action: draft.action,
  at,
  version,
  ...(draft.keys === undefined ? {} : { keys: draft.keys }),
  ...(actor === undefined ? {} : { actor }),
});

const tenantOf = (input: InstallTenantInput, externalId: string, at: number): Tenant => ({
  key: tenantKeyOf({ platform: input.platform, kind: input.kind, externalId }),
  platform: input.platform,
  kind: input.kind,
  externalId,
  installedAt: at,
  ...(input.name === undefined ? {} : { name: input.name }),
});

/**
 * Builds the tenant store over an adapter.
 *
 * Mutations retry bounded compare-and-set conflicts, so concurrent updates to
 * disjoint config keys both land and a hot flag write does not fail a request.
 * Exhausting the retries surfaces `TenancyVersionConflict`.
 */
export const makeTenantStore = (
  adapter: TenancyAdapterShape,
  options: TenantStoreOptions = {},
): TenantStoreShape => {
  const clock = options.clock ?? nowMillis;
  const attempts = Math.max(1, Math.trunc(options.attempts ?? 8));

  const existing = (
    key: TenantKey,
  ): Effect.Effect<TenantRecord, TenancyStoreError | TenantNotFound> =>
    adapter
      .load(key)
      .pipe(Effect.flatMap((found) => Effect.fromOption(found, () => tenantNotFound(key))));

  const mutate = <E2>(
    key: TenantKey,
    actor: string | undefined,
    update: (current: TenantRecord, now: number) => Result.Result<Mutation, E2>,
  ): Effect.Effect<
    TenantRecord,
    TenancyStoreError | TenantNotFound | TenancyVersionConflict | E2
  > => {
    const loop = (
      remaining: number,
    ): Effect.Effect<
      TenantRecord,
      TenancyStoreError | TenantNotFound | TenancyVersionConflict | E2
    > =>
      Effect.gen(function* () {
        const current = yield* existing(key);
        const now = clock();
        const computed = update(current, now);
        if (Result.isFailure(computed)) return yield* Effect.fail(computed.failure);
        const mutation = computed.success;
        const state = mutation.state;
        if (state === undefined) return current;
        const version = current.version + 1;
        const next: TenantRecord = {
          tenant: current.tenant,
          version,
          config: state.config,
          flags: state.flags,
          components: state.components,
          secrets: state.secrets,
          updatedAt: now,
        };
        const audit =
          mutation.audit === undefined
            ? []
            : [auditRecord(current.tenant.key, mutation.audit, actor, now, version)];
        yield* adapter
          .commit({ key, expectedVersion: current.version, record: next, audit })
          .pipe(
            Effect.catchTag("TenancyVersionConflict", (conflict) =>
              remaining <= 1 ? Effect.fail(conflict) : loop(remaining - 1),
            ),
          );
        return next;
      });
    return loop(attempts);
  };

  const install = (
    input: InstallTenantInput,
  ): Effect.Effect<TenantRecord, TenancyStoreError | TenantAlreadyInstalled | TenantNotResolved> =>
    Effect.gen(function* () {
      const externalId = input.externalId.trim();
      if (!Schema.is(Schema.NonEmptyString)(externalId)) {
        return yield* tenantNotResolved(input.platform, "missing-id");
      }
      if (input.kind !== tenantKindFor(input.platform)) {
        return yield* tenantNotResolved(input.platform, "kind-mismatch");
      }
      const now = clock();
      const tenant = tenantOf(input, externalId, now);
      const reserved =
        reservedIn(input.config) ??
        reservedIn(input.flags) ??
        reservedIn(input.components) ??
        reservedIn(input.secrets);
      if (reserved !== undefined) {
        return yield* invalidInput(`Tenant entry name "${reserved}" is reserved`);
      }
      const config = yield* decodeOrFail(TenantConfig, input.config ?? {}, "Tenant config");
      const flags = yield* decodeOrFail(
        Schema.Record(Schema.String, FeatureFlag),
        input.flags ?? {},
        "Tenant flags",
      );
      const components = yield* decodeOrFail(
        Schema.Record(Schema.String, ComponentEntry),
        input.components ?? {},
        "Tenant components",
      );
      const secrets = yield* decodeOrFail(
        Schema.Record(Schema.String, SecretRef),
        input.secrets ?? {},
        "Tenant secrets",
      );
      const record: TenantRecord = {
        tenant,
        version: 1,
        config,
        flags,
        components,
        secrets,
        updatedAt: now,
      };
      const audit = auditRecord(
        tenant.key,
        { action: "tenant.installed" },
        input.actor,
        now,
        record.version,
      );
      yield* adapter
        .commit({ key: tenant.key, expectedVersion: null, record, audit: [audit] })
        .pipe(
          Effect.catchTag("TenancyVersionConflict", () =>
            Effect.fail(tenantAlreadyInstalled(tenant.key)),
          ),
        );
      return record;
    });

  const uninstall = (
    key: TenantKey,
    options: TenantMutationOptions = {},
  ): Effect.Effect<void, TenancyStoreError | TenantNotFound | TenancyVersionConflict> => {
    const loop = (
      remaining: number,
    ): Effect.Effect<void, TenancyStoreError | TenantNotFound | TenancyVersionConflict> =>
      Effect.gen(function* () {
        const current = yield* existing(key);
        const now = clock();
        const audit = auditRecord(
          key,
          { action: "tenant.uninstalled" },
          options.actor,
          now,
          current.version + 1,
        );
        yield* adapter
          .remove({ key, expectedVersion: current.version, audit: [audit] })
          .pipe(
            Effect.catchTag("TenancyVersionConflict", (conflict) =>
              remaining <= 1 ? Effect.fail(conflict) : loop(remaining - 1),
            ),
          );
      });
    return loop(attempts);
  };

  const removeEntry = <A>(
    record: Readonly<Record<string, A>>,
    name: string,
  ): Readonly<Record<string, A>> | undefined => {
    if (!Object.hasOwn(record, name)) return undefined;
    const copy: Record<string, A> = { ...record };
    delete copy[name];
    return copy;
  };

  return {
    adapter: adapter.name,
    install,
    get: (key) => adapter.load(key),
    list: (options = {}) => adapter.page(options),
    uninstall,
    setConfigValue: (key, name, value, options = {}) =>
      Effect.gen(function* () {
        if (reservedKeys.has(name)) {
          return yield* invalidInput(`Config name "${name}" is reserved`);
        }
        const decoded = yield* decodeOrFail(ConfigValue, value, `Config value "${name}"`);
        return yield* mutate(key, options.actor, (current) => {
          const config: Record<string, ConfigValue> = { ...current.config };
          config[name] = decoded;
          return Result.succeed({
            state: { ...stateOf(current), config },
            audit: { action: "config.updated", keys: [name] },
          });
        });
      }),
    removeConfigValue: (key, name, options = {}) =>
      mutate(key, options.actor, (current) => {
        const config = removeEntry(current.config, name);
        if (config === undefined) return Result.succeed({});
        return Result.succeed({
          state: { ...stateOf(current), config },
          audit: { action: "config.removed", keys: [name] },
        });
      }),
    setFlag: (key, flag: FeatureFlagInput, options = {}) =>
      Effect.gen(function* () {
        const decoded = yield* decodeOrFail(FeatureFlagInput, flag, "Feature flag");
        if (reservedKeys.has(decoded.key)) {
          return yield* invalidInput(`Flag name "${decoded.key}" is reserved`);
        }
        return yield* mutate(key, options.actor, (current, now) => {
          const stored: FeatureFlag = {
            key: decoded.key,
            enabled: decoded.enabled,
            updatedAt: now,
            ...(decoded.allow === undefined ? {} : { allow: decoded.allow }),
            ...(decoded.deny === undefined ? {} : { deny: decoded.deny }),
            ...(decoded.rollout === undefined ? {} : { rollout: decoded.rollout }),
          };
          const flags: Record<string, FeatureFlag> = { ...current.flags };
          flags[decoded.key] = stored;
          return Result.succeed({
            state: { ...stateOf(current), flags },
            audit: { action: "flag.updated", keys: [decoded.key] },
          });
        });
      }),
    removeFlag: (key, flag, options = {}) =>
      mutate(key, options.actor, (current) => {
        const flags = removeEntry(current.flags, flag);
        if (flags === undefined) return Result.succeed({});
        return Result.succeed({
          state: { ...stateOf(current), flags },
          audit: { action: "flag.removed", keys: [flag] },
        });
      }),
    registerComponent: (key, component, input = {}, options = {}) =>
      Effect.gen(function* () {
        if (reservedKeys.has(component)) {
          return yield* invalidInput(`Component name "${component}" is reserved`);
        }
        const decoded = yield* decodeOrFail(ComponentInput, input, "Component input");
        return yield* mutate(key, options.actor, (current, now) => {
          const previous = current.components[component];
          const version = decoded.version ?? previous?.version;
          const entry: ComponentEntry = {
            enabled: decoded.enabled ?? previous?.enabled ?? true,
            registeredAt: previous?.registeredAt ?? now,
            ...(version === undefined ? {} : { version }),
          };
          const components: Record<string, ComponentEntry> = { ...current.components };
          components[component] = entry;
          return Result.succeed({
            state: { ...stateOf(current), components },
            audit: { action: "component.registered", keys: [component] },
          });
        });
      }),
    unregisterComponent: (key, component, options = {}) =>
      mutate(key, options.actor, (current) => {
        const components = removeEntry(current.components, component);
        if (components === undefined) return Result.succeed({});
        return Result.succeed({
          state: { ...stateOf(current), components },
          audit: { action: "component.removed", keys: [component] },
        });
      }),
    attachSecret: (key, name, ref, options = {}) =>
      Effect.gen(function* () {
        if (reservedKeys.has(name)) {
          return yield* invalidInput(`Secret name "${name}" is reserved`);
        }
        const decoded = yield* decodeOrFail(SecretRef, ref, `Secret reference "${name}"`);
        return yield* mutate(key, options.actor, (current) => {
          const secrets: Record<string, SecretRef> = { ...current.secrets };
          secrets[name] = decoded;
          return Result.succeed({
            state: { ...stateOf(current), secrets },
            audit: { action: "secret.attached", keys: [name] },
          });
        });
      }),
    detachSecret: (key, name, options = {}) =>
      mutate(key, options.actor, (current) => {
        const secrets = removeEntry(current.secrets, name);
        if (secrets === undefined) return Result.succeed({});
        return Result.succeed({
          state: { ...stateOf(current), secrets },
          audit: { action: "secret.detached", keys: [name] },
        });
      }),
    evaluateFlag: (key, flag, subject) =>
      Effect.gen(function* () {
        const record = yield* existing(key);
        const definition = Object.hasOwn(record.flags, flag) ? record.flags[flag] : undefined;
        if (definition === undefined) return yield* flagNotFound(key, flag);
        return evaluateFlagValue(record.tenant.key, definition, subject ?? record.tenant.key);
      }),
    audit: (key, options = {}) => adapter.audit(key, options),
  };
};

/** A layer for an adapter the application already owns. */
export const tenantStoreLayer = (
  adapter: TenancyAdapterShape,
  options: TenantStoreOptions = {},
): Layer.Layer<TenantStore> => Layer.succeed(TenantStore, makeTenantStore(adapter, options));

/** The in-process tenancy stack for tests and single-process bots. */
export const MemoryTenancy = {
  layer: (options: TenantStoreOptions = {}): Layer.Layer<TenantStore> =>
    Layer.effect(
      TenantStore,
      Effect.map(memoryAdapter(), (adapter) => makeTenantStore(adapter, options)),
    ),
  make: (options: TenantStoreOptions = {}): Effect.Effect<TenantStoreShape> =>
    Effect.map(memoryAdapter(), (adapter) => makeTenantStore(adapter, options)),
} as const;
