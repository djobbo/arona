import { Option, Schema } from "effect";

/** The writing direction a locale is displayed in. */
export const TextDirection = Schema.Literals(["ltr", "rtl"]);
export type TextDirection = Schema.Schema.Type<typeof TextDirection>;

/**
 * The locale facts a platform message needs before it is rendered.
 *
 * `direction` is carried alongside the text so a host can set a platform's
 * right-to-left flag without re-parsing the locale.
 */
export const LocaleMetadata = Schema.Struct({
  locale: Schema.String,
  language: Schema.String,
  script: Schema.optional(Schema.String),
  region: Schema.optional(Schema.String),
  direction: TextDirection,
});
export type LocaleMetadata = Schema.Schema.Type<typeof LocaleMetadata>;

/** Languages whose default script is right-to-left. */
const rtlLanguages = new Set([
  "ar",
  "arc",
  "ckb",
  "dv",
  "fa",
  "he",
  "khw",
  "ks",
  "ku",
  "nqo",
  "prs",
  "ps",
  "sd",
  "syr",
  "ug",
  "ur",
  "yi",
]);

/** Scripts written right-to-left. */
const rtlScripts = new Set([
  "Adlm",
  "Arab",
  "Armi",
  "Avst",
  "Hebr",
  "Mand",
  "Mero",
  "Nkoo",
  "Phnx",
  "Rohg",
  "Samr",
  "Syrc",
  "Thaa",
  "Yezi",
]);

const englishMetadata: LocaleMetadata = {
  locale: "en",
  language: "en",
  direction: "ltr",
};

/**
 * Canonicalizes a BCP 47 tag, returning `None` for anything `Intl` rejects.
 *
 * Dictionaries and overrides should store canonical tags. Resolution still
 * normalizes every candidate so platform payloads such as `en-us` work.
 */
export const normalizeLocale = (input: string): Option.Option<string> => {
  try {
    const [canonical] = Intl.getCanonicalLocales(input);
    return canonical === undefined ? Option.none() : Option.some(canonical);
  } catch {
    return Option.none();
  }
};

/** Canonical locale metadata, or `None` when the tag is invalid. */
export const localeMetadata = (input: string): Option.Option<LocaleMetadata> =>
  Option.map(normalizeLocale(input), (locale) => {
    const parsed = new Intl.Locale(locale);
    const maximized = parsed.maximize();
    const script = parsed.script ?? maximized.script;
    const region = parsed.region;
    const direction =
      rtlScripts.has(script ?? "") || rtlLanguages.has(parsed.language) ? "rtl" : "ltr";
    return {
      locale,
      language: parsed.language,
      ...(script === undefined ? {} : { script }),
      ...(region === undefined ? {} : { region }),
      direction,
    };
  });

/** Metadata for a resolved locale, falling back to the English shape. */
export const localeMetadataOrEnglish = (input: string): LocaleMetadata =>
  Option.getOrElse(localeMetadata(input), () => englishMetadata);

/** The display direction for a locale tag. Invalid tags are left-to-right. */
export const directionOf = (input: string): TextDirection =>
  localeMetadataOrEnglish(input).direction;

/** Locale candidates from the most specific tag to its language. */
const localeParents = (input: string): ReadonlyArray<string> => {
  const canonical = normalizeLocale(input);
  if (Option.isNone(canonical)) return [];
  const locale = new Intl.Locale(canonical.value);
  const candidates: Array<string> = [canonical.value];
  if (locale.script !== undefined && locale.region !== undefined) {
    candidates.push(`${locale.language}-${locale.script}`);
  }
  candidates.push(locale.language);
  return candidates;
};

export interface FallbackOptions {
  /** Application fallbacks, tried in order after the requested locale. */
  readonly fallbacks?: ReadonlyArray<string>;
  /** The locale used when no explicit or platform hint resolves. */
  readonly defaultLocale?: string;
  /** Append `en` as the final universal fallback. Defaults to `true`. */
  readonly includeEnglish?: boolean;
}

/**
 * Builds the ordered locale chain used for every dictionary lookup.
 *
 * The chain is deterministic for the same inputs: requested locale, its
 * progressively less specific parents, explicit fallbacks, the default locale,
 * then English. Duplicates and invalid tags are removed while preserving the
 * first occurrence.
 */
export const fallbackChain = (
  requested: string | undefined,
  options: FallbackOptions = {},
): ReadonlyArray<string> => {
  const out: Array<string> = [];
  const add = (candidate: string | undefined): void => {
    if (candidate === undefined) return;
    for (const locale of localeParents(candidate)) {
      if (!out.includes(locale)) out.push(locale);
    }
  };

  add(requested);
  for (const fallback of options.fallbacks ?? []) add(fallback);
  add(options.defaultLocale);
  if (options.includeEnglish !== false) add("en");
  return out;
};
