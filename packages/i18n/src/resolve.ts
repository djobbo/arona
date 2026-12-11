import { Effect, Option, Schema } from "effect";
import {
  fallbackChain,
  localeMetadataOrEnglish,
  normalizeLocale,
  LocaleMetadata,
  type FallbackOptions,
} from "./locale";
import { LocaleStore } from "./store";

/** Where the resolved locale came from, in precedence order. */
export const LocaleSource = Schema.Literals([
  "explicit",
  "user",
  "tenant",
  "preferred",
  "platform-user",
  "platform-space",
  "default",
  "fallback",
]);
export type LocaleSource = Schema.Schema.Type<typeof LocaleSource>;

/** The platform a locale hint came from. */
export const LocalePlatform = Schema.Literals(["discord", "slack", "telegram", "manual"]);
export type LocalePlatform = Schema.Schema.Type<typeof LocalePlatform>;

/**
 * A platform-neutral locale hint.
 *
 * Platform helpers below map Discord, Slack, and Telegram payload fields onto
 * this shape. Keeping the resolver structural means a new chat platform only
 * needs a small mapper, not a new resolver.
 */
export const LocaleContext = Schema.Struct({
  platform: LocalePlatform,
  tenantId: Schema.optional(Schema.String),
  userId: Schema.optional(Schema.String),
  explicitLocale: Schema.optional(Schema.String),
  preferredLocales: Schema.optional(Schema.Array(Schema.String)),
  userLocale: Schema.optional(Schema.String),
  spaceLocale: Schema.optional(Schema.String),
});
export type LocaleContext = Schema.Schema.Type<typeof LocaleContext>;

/** The locale decision plus the ordered chain used for per-key fallback. */
export const ResolvedLocale = Schema.Struct({
  locale: Schema.String,
  requestedLocale: Schema.String,
  source: LocaleSource,
  chain: Schema.Array(Schema.String),
  metadata: LocaleMetadata,
});
export type ResolvedLocale = Schema.Schema.Type<typeof ResolvedLocale>;

export interface ResolveOptions extends FallbackOptions {
  readonly overrides?: {
    readonly user?: string | undefined;
    readonly tenant?: string | undefined;
  };
}

interface Candidate {
  readonly value: string | undefined;
  readonly source: LocaleSource;
}

const firstValid = (candidates: ReadonlyArray<Candidate>): Candidate | undefined => {
  for (const candidate of candidates) {
    if (candidate.value === undefined) continue;
    const normalized = normalizeLocale(candidate.value);
    if (Option.isSome(normalized)) {
      return { value: normalized.value, source: candidate.source };
    }
  }
  return undefined;
};

/**
 * Resolves a locale from an already-collected context.
 *
 * Precedence is deliberate: an explicit call-site override wins, then the
 * user's stored override, the tenant default, any ordered application
 * preferences, the platform user locale, the platform space locale, and finally
 * the configured default. The returned chain adds language parents and English
 * so individual missing keys can still fall back.
 */
export const resolveLocaleNow = (
  context: LocaleContext,
  options: ResolveOptions = {},
): ResolvedLocale => {
  const preferred = (context.preferredLocales ?? []).map((value): Candidate => ({
    value,
    source: "preferred",
  }));
  const candidates: ReadonlyArray<Candidate> = [
    { value: context.explicitLocale, source: "explicit" },
    { value: options.overrides?.user, source: "user" },
    { value: options.overrides?.tenant, source: "tenant" },
    ...preferred,
    { value: context.userLocale, source: "platform-user" },
    { value: context.spaceLocale, source: "platform-space" },
    { value: options.defaultLocale, source: "default" },
  ];

  const found = firstValid(candidates);
  const requestedLocale =
    found?.value ?? Option.getOrElse(normalizeLocale(options.defaultLocale ?? "en"), () => "en");
  const chain = fallbackChain(requestedLocale, options);
  const locale = chain[0] ?? "en";
  return {
    locale,
    requestedLocale,
    source: found?.source ?? "fallback",
    chain,
    metadata: localeMetadataOrEnglish(locale),
  };
};

/**
 * Resolves a locale and applies any per-user or per-tenant override.
 *
 * Providing `LocaleStore.layerMemory` enables overrides; without a store the
 * effect behaves like {@link resolveLocaleNow}. The service is optional so
 * stateless bots do not need to provide a store just to read a locale.
 */
export const resolveLocale = (
  context: LocaleContext,
  options: ResolveOptions = {},
): Effect.Effect<ResolvedLocale> =>
  Effect.gen(function* () {
    const store = yield* Effect.serviceOption(LocaleStore);
    const user =
      Option.isSome(store) && context.userId !== undefined
        ? yield* store.value.user(context.tenantId, context.userId)
        : Option.none<string>();
    const tenant =
      Option.isSome(store) && context.tenantId !== undefined
        ? yield* store.value.tenant(context.tenantId)
        : Option.none<string>();
    const overrides = {
      ...options.overrides,
      ...(Option.isSome(user) ? { user: user.value } : {}),
      ...(Option.isSome(tenant) ? { tenant: tenant.value } : {}),
    };
    return resolveLocaleNow(context, { ...options, overrides });
  });

export interface DiscordLocaleInput {
  readonly tenantId?: string | undefined;
  readonly userId?: string | undefined;
  readonly interactionLocale?: string | undefined;
  readonly guildLocale?: string | undefined;
  readonly preferredLocales?: ReadonlyArray<string> | undefined;
}

/** Maps Discord interaction and guild locale fields onto a locale context. */
export const fromDiscord = (input: DiscordLocaleInput): LocaleContext => ({
  platform: "discord",
  ...(input.tenantId === undefined ? {} : { tenantId: input.tenantId }),
  ...(input.userId === undefined ? {} : { userId: input.userId }),
  ...(input.interactionLocale === undefined ? {} : { userLocale: input.interactionLocale }),
  ...(input.guildLocale === undefined ? {} : { spaceLocale: input.guildLocale }),
  ...(input.preferredLocales === undefined ? {} : { preferredLocales: input.preferredLocales }),
});

export interface SlackLocaleInput {
  readonly tenantId?: string | undefined;
  readonly userId?: string | undefined;
  readonly userLocale?: string | undefined;
  readonly workspaceLocale?: string | undefined;
  readonly preferredLocales?: ReadonlyArray<string> | undefined;
}

/** Maps Slack user and workspace locale fields onto a locale context. */
export const fromSlack = (input: SlackLocaleInput): LocaleContext => ({
  platform: "slack",
  ...(input.tenantId === undefined ? {} : { tenantId: input.tenantId }),
  ...(input.userId === undefined ? {} : { userId: input.userId }),
  ...(input.userLocale === undefined ? {} : { userLocale: input.userLocale }),
  ...(input.workspaceLocale === undefined ? {} : { spaceLocale: input.workspaceLocale }),
  ...(input.preferredLocales === undefined ? {} : { preferredLocales: input.preferredLocales }),
});

export interface TelegramLocaleInput {
  readonly tenantId?: string | undefined;
  readonly userId?: string | undefined;
  readonly languageCode?: string | undefined;
  readonly preferredLocales?: ReadonlyArray<string> | undefined;
}

/** Maps Telegram's `from.language_code` onto a locale context. */
export const fromTelegram = (input: TelegramLocaleInput): LocaleContext => ({
  platform: "telegram",
  ...(input.tenantId === undefined ? {} : { tenantId: input.tenantId }),
  ...(input.userId === undefined ? {} : { userId: input.userId }),
  ...(input.languageCode === undefined ? {} : { userLocale: input.languageCode }),
  ...(input.preferredLocales === undefined ? {} : { preferredLocales: input.preferredLocales }),
});

/** A context for tests, CLIs, or a bot's own settings command. */
export const manualLocale = (
  locale: string,
  input: Omit<DiscordLocaleInput, "interactionLocale" | "guildLocale"> = {},
): LocaleContext => ({
  platform: "manual",
  explicitLocale: locale,
  ...(input.tenantId === undefined ? {} : { tenantId: input.tenantId }),
  ...(input.userId === undefined ? {} : { userId: input.userId }),
  ...(input.preferredLocales === undefined ? {} : { preferredLocales: input.preferredLocales }),
});

export type { LocaleMetadata };
