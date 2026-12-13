import { DateTime, Effect, Option, Predicate, Result, Schema } from "effect";
import {
  availableLocales,
  type AnyMessageDefinition,
  type Messages,
  type ParamsOf,
} from "./dictionary";
import { formatDateTime, formatNumber } from "./format";
import { localeMetadataOrEnglish, type LocaleMetadata, type TextDirection } from "./locale";
import {
  resolveLocale,
  resolveLocaleNow,
  type LocaleContext,
  type LocaleSource,
  type LocalePlatform,
  type ResolvedLocale,
} from "./resolve";

/** Why a translation could not use a message template. */
export const MissingReason = Schema.Literals([
  "missing-key",
  "missing-plural-form",
  "invalid-params",
]);
export type MissingReason = Schema.Schema.Type<typeof MissingReason>;

/** One actionable missing-translation record. */
export const MissingKey = Schema.Struct({
  key: Schema.String,
  locale: Schema.String,
  requestedLocale: Schema.String,
  reason: MissingReason,
  detail: Schema.optional(Schema.String),
});
export type MissingKey = Schema.Schema.Type<typeof MissingKey>;

/** Collects missing translations for logs, tests, or a translator dashboard. */
export interface MissingKeyCollector {
  readonly entries: ReadonlyArray<MissingKey>;
  readonly report: (missing: MissingKey) => void;
}

/** Creates a synchronous collector for a translator. */
export const makeMissingKeyCollector = (): MissingKeyCollector => {
  const entries: Array<MissingKey> = [];
  return {
    get entries() {
      return entries.slice();
    },
    report: (missing) => {
      entries.push(missing);
    },
  };
};

/** A translation plus the locale decision and safety metadata. */
export const TranslationResult = Schema.Struct({
  key: Schema.String,
  text: Schema.String,
  locale: Schema.String,
  requestedLocale: Schema.String,
  direction: Schema.Literals(["ltr", "rtl"]),
  usedFallback: Schema.Boolean,
  missing: Schema.Boolean,
});
export type TranslationResult = Schema.Schema.Type<typeof TranslationResult>;

export interface TranslatorOptions {
  /** The locale to request. Invalid tags are ignored in favour of fallbacks. */
  readonly locale?: string;
  /** The platform this translator renders for. Defaults to `manual`. */
  readonly platform?: LocalePlatform;
  /** Ordered application preferences considered before platform hints. */
  readonly preferredLocales?: ReadonlyArray<string>;
  readonly fallbacks?: ReadonlyArray<string>;
  readonly defaultLocale?: string;
  readonly includeEnglish?: boolean;
  /** IANA zone used when a parameter is a date or `DateTime`. Defaults to UTC. */
  readonly timeZone?: string;
  /** Defaults to every locale present in the dictionary. */
  readonly availableLocales?: ReadonlyArray<string>;
  /** A pre-resolved decision, for callers that already resolved overrides. */
  readonly resolved?: ResolvedLocale;
  readonly collector?: MissingKeyCollector;
  readonly onMissing?: (missing: MissingKey) => void;
}

interface Rendered {
  readonly text: string;
  readonly locale: string;
  readonly usedFallback: boolean;
  readonly missing: boolean;
}

/** A typed translator over one dictionary. */
export interface Translator<Dictionary extends Messages> {
  readonly dictionary: Dictionary;
  readonly platform: LocalePlatform;
  readonly locale: string;
  readonly requestedLocale: string;
  readonly source: LocaleSource;
  readonly chain: ReadonlyArray<string>;
  readonly metadata: LocaleMetadata;
  readonly direction: TextDirection;
  readonly availableLocales: ReadonlyArray<string>;
  readonly missing: ReadonlyArray<MissingKey>;
  readonly t: <Key extends keyof Dictionary & string>(
    key: Key,
    params: ParamsOf<Dictionary[Key]>,
  ) => string;
  readonly translate: <Key extends keyof Dictionary & string>(
    key: Key,
    params: ParamsOf<Dictionary[Key]>,
  ) => TranslationResult;
}

const placeholderPattern = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

const interpolate = (
  template: string,
  values: Readonly<Record<string, string>>,
): { readonly text: string; readonly missing: ReadonlyArray<string> } => {
  const missing: Array<string> = [];
  const text = template.replace(placeholderPattern, (match, name: string) => {
    const value = values[name];
    if (value === undefined) {
      missing.push(name);
      return match;
    }
    return value;
  });
  return { text, missing };
};

const formatParamValue = (value: unknown, locale: string, timeZone: string | undefined): string => {
  if (Predicate.isString(value)) return value;
  if (Predicate.isNumber(value)) return formatNumber(value, { locale });
  if (Predicate.isBigInt(value)) return formatNumber(value, { locale });
  if (Predicate.isBoolean(value)) return String(value);
  if (DateTime.isDateTime(value)) {
    return formatDateTime(value, {
      locale,
      ...(timeZone === undefined ? {} : { timeZone }),
    });
  }
  if (Predicate.isDate(value)) {
    return formatDateTime(DateTime.makeUnsafe(value), {
      locale,
      ...(timeZone === undefined ? {} : { timeZone }),
    });
  }
  return "";
};

const valuesOf = (
  record: Readonly<Record<string, unknown>>,
  locale: string,
  timeZone: string | undefined,
): Readonly<Record<string, string>> =>
  Object.fromEntries(
    Object.entries(record).map(([name, value]): readonly [string, string] => [
      name,
      formatParamValue(value, locale, timeZone),
    ]),
  );

const recordOf = (value: unknown): Readonly<Record<string, unknown>> =>
  Option.getOrElse(
    Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))(value),
    () => ({}),
  );

/**
 * Creates a synchronous translator from a dictionary and explicit options.
 *
 * Use {@link createTranslatorFor} when a `LocaleStore` should contribute user
 * or tenant overrides.
 */
export const createTranslator = <Dictionary extends Messages>(
  dictionary: Dictionary,
  options: TranslatorOptions = {},
): Translator<Dictionary> => {
  const platform = options.platform ?? "manual";
  const context: LocaleContext = {
    platform,
    ...(options.locale === undefined ? {} : { explicitLocale: options.locale }),
    ...(options.preferredLocales === undefined
      ? {}
      : { preferredLocales: options.preferredLocales }),
  };
  const resolved = options.resolved ?? resolveLocaleNow(context, options);
  const collector = options.collector ?? makeMissingKeyCollector();
  const lookup: Messages = dictionary;
  const locales = options.availableLocales ?? availableLocales(dictionary);

  const report = (missing: MissingKey): void => {
    collector.report(missing);
    options.onMissing?.(missing);
  };

  const missingFor = (key: string, reason: MissingReason, detail?: string): MissingKey => ({
    key,
    locale: resolved.locale,
    requestedLocale: resolved.requestedLocale,
    reason,
    ...(detail === undefined ? {} : { detail }),
  });

  const render = (key: string, params: unknown): Rendered => {
    const definition: AnyMessageDefinition | undefined = lookup[key];
    if (definition === undefined) {
      report(missingFor(key, "missing-key"));
      return { text: key, locale: resolved.locale, usedFallback: false, missing: true };
    }

    const decoded = Schema.decodeUnknownResult(definition.params)(params);
    if (Result.isFailure(decoded)) {
      report(missingFor(key, "invalid-params", decoded.failure.message));
      return { text: key, locale: resolved.locale, usedFallback: false, missing: true };
    }
    const values = recordOf(decoded.success);

    for (const locale of resolved.chain) {
      const text = definition.texts[locale];
      if (text === undefined) continue;
      const usedFallback = locale !== resolved.locale;
      if (Predicate.isString(text)) {
        const interpolated = interpolate(text, valuesOf(values, locale, options.timeZone));
        if (interpolated.missing.length > 0) {
          report(
            missingFor(
              key,
              "invalid-params",
              `missing parameter values: ${interpolated.missing.join(", ")}`,
            ),
          );
        }
        return {
          text: interpolated.text,
          locale,
          usedFallback,
          missing: interpolated.missing.length > 0,
        };
      }

      const count = values["count"];
      if (!Predicate.isNumber(count)) {
        report(missingFor(key, "invalid-params", "plural message requires a numeric count"));
        return { text: key, locale: resolved.locale, usedFallback: false, missing: true };
      }
      const category = new Intl.PluralRules(locale).select(count);
      const form = text[category] ?? text.other;
      if (form === undefined) {
        report(missingFor(key, "missing-plural-form", `no form for ${category}`));
        continue;
      }
      const interpolated = interpolate(form, valuesOf(values, locale, options.timeZone));
      if (interpolated.missing.length > 0) {
        report(
          missingFor(
            key,
            "invalid-params",
            `missing parameter values: ${interpolated.missing.join(", ")}`,
          ),
        );
      }
      return {
        text: interpolated.text,
        locale,
        usedFallback,
        missing: interpolated.missing.length > 0,
      };
    }

    report(missingFor(key, "missing-key"));
    return { text: key, locale: resolved.locale, usedFallback: false, missing: true };
  };

  const translate = <Key extends keyof Dictionary & string>(
    key: Key,
    params: ParamsOf<Dictionary[Key]>,
  ): TranslationResult => {
    const rendered = render(key, params);
    return {
      key,
      text: rendered.text,
      locale: rendered.locale,
      requestedLocale: resolved.requestedLocale,
      direction: localeMetadataOrEnglish(rendered.locale).direction,
      usedFallback: rendered.usedFallback,
      missing: rendered.missing,
    };
  };

  return {
    dictionary,
    platform,
    locale: resolved.locale,
    requestedLocale: resolved.requestedLocale,
    source: resolved.source,
    chain: resolved.chain,
    metadata: localeMetadataOrEnglish(resolved.locale),
    direction: localeMetadataOrEnglish(resolved.locale).direction,
    availableLocales: locales,
    get missing() {
      return collector.entries;
    },
    t: (key, params) => render(key, params).text,
    translate,
  };
};

/**
 * Resolves platform, user, and tenant hints through a `LocaleStore`, then
 * creates a translator for the resulting chain.
 */
export const createTranslatorFor = <Dictionary extends Messages>(
  dictionary: Dictionary,
  context: LocaleContext,
  options: TranslatorOptions = {},
): Effect.Effect<Translator<Dictionary>> =>
  Effect.map(resolveLocale(context, options), (resolved) =>
    createTranslator(dictionary, { ...options, platform: context.platform, resolved }),
  );
