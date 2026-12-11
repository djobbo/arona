import { Context, Effect, HashMap, Layer, Option, Ref, Schema } from "effect";
import { normalizeLocale } from "./locale";

/** A locale override could not be stored because its tag is invalid. */
export class InvalidLocale extends Schema.TaggedError<
  InvalidLocale,
  { readonly brand: unique symbol }
>()("InvalidLocale", {
  message: Schema.String,
  locale: Schema.String,
  code: Schema.optional(Schema.String),
  repair: Schema.optional(Schema.String),
}) {}

/** The per-tenant and per-user overrides layered over platform locales. */
export interface LocaleStoreShape {
  /** The tenant's default locale, if one is configured. */
  readonly tenant: (tenantId: string) => Effect.Effect<Option.Option<string>>;
  /** The user's override inside a tenant, if one is configured. */
  readonly user: (
    tenantId: string | undefined,
    userId: string,
  ) => Effect.Effect<Option.Option<string>>;
  readonly setTenant: (tenantId: string, locale: string) => Effect.Effect<void, InvalidLocale>;
  readonly setUser: (
    tenantId: string | undefined,
    userId: string,
    locale: string,
  ) => Effect.Effect<void, InvalidLocale>;
  readonly clearTenant: (tenantId: string) => Effect.Effect<void>;
  readonly clearUser: (tenantId: string | undefined, userId: string) => Effect.Effect<void>;
}

/** The locale override store, provided as an Effect service. */
export class LocaleStore extends Context.Service<LocaleStore, LocaleStoreShape>()(
  "@arona/i18n/LocaleStore",
) {}

/** Initial values for the in-memory adapter. */
export interface LocaleStoreSeed {
  readonly tenants?: Readonly<Record<string, string>>;
  readonly users?: ReadonlyArray<{
    readonly tenantId?: string;
    readonly userId: string;
    readonly locale: string;
  }>;
}

interface MemoryState {
  readonly tenants: HashMap.HashMap<string, string>;
  readonly users: HashMap.HashMap<string, string>;
}

const userKey = (tenantId: string | undefined, userId: string): string =>
  `${JSON.stringify(tenantId ?? null)}:${userId}`;

const invalidLocale = (locale: string): InvalidLocale =>
  new InvalidLocale({
    message: `Invalid locale tag: ${locale}`,
    locale,
    code: "i18n/locale",
    repair: "Use a BCP 47 tag such as en, en-US, pt-BR, or zh-Hant-TW.",
  });

const canonical = (locale: string): Effect.Effect<string, InvalidLocale> =>
  Effect.fromOption(normalizeLocale(locale), () => invalidLocale(locale));

/**
 * Creates an independent in-memory locale store.
 *
 * The store keeps persistent `HashMap`s behind a `Ref`, so writes copy only the
 * affected path instead of cloning the whole override map.
 */
export const make = (seed: LocaleStoreSeed = {}): Effect.Effect<LocaleStoreShape, InvalidLocale> =>
  Effect.gen(function* () {
    let tenants = HashMap.empty<string, string>();
    for (const [tenantId, locale] of Object.entries(seed.tenants ?? {})) {
      tenants = HashMap.set(tenants, tenantId, yield* canonical(locale));
    }

    let users = HashMap.empty<string, string>();
    for (const entry of seed.users ?? []) {
      users = HashMap.set(
        users,
        userKey(entry.tenantId, entry.userId),
        yield* canonical(entry.locale),
      );
    }

    const ref = yield* Ref.make<MemoryState>({ tenants, users });

    return LocaleStore.of({
      tenant: (tenantId) =>
        Effect.map(Ref.get(ref), (state) => HashMap.get(state.tenants, tenantId)),
      user: (tenantId, userId) =>
        Effect.map(Ref.get(ref), (state) => HashMap.get(state.users, userKey(tenantId, userId))),
      setTenant: (tenantId, locale) =>
        Effect.gen(function* () {
          const value = yield* canonical(locale);
          yield* Ref.update(ref, (state) => ({
            ...state,
            tenants: HashMap.set(state.tenants, tenantId, value),
          }));
        }),
      setUser: (tenantId, userId, locale) =>
        Effect.gen(function* () {
          const value = yield* canonical(locale);
          yield* Ref.update(ref, (state) => ({
            ...state,
            users: HashMap.set(state.users, userKey(tenantId, userId), value),
          }));
        }),
      clearTenant: (tenantId) =>
        Ref.update(ref, (state) => ({
          ...state,
          tenants: HashMap.remove(state.tenants, tenantId),
        })),
      clearUser: (tenantId, userId) =>
        Ref.update(ref, (state) => ({
          ...state,
          users: HashMap.remove(state.users, userKey(tenantId, userId)),
        })),
    });
  });

/** A fresh in-memory `LocaleStore` layer. */
export const layerMemory = (seed: LocaleStoreSeed = {}): Layer.Layer<LocaleStore, InvalidLocale> =>
  Layer.effect(
    LocaleStore,
    Effect.map(make(seed), (store) => store),
  );
