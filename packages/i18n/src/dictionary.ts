import { Option, Predicate, Schema } from "effect";
import { normalizeLocale } from "./locale";

/** The CLDR plural categories `Intl.PluralRules` can return. */
export const PluralCategory = Schema.Literals(["zero", "one", "two", "few", "many", "other"]);
export type PluralCategory = Schema.Schema.Type<typeof PluralCategory>;

/** One localized plural form. `other` is mandatory. */
export const PluralText = Schema.Struct({
  zero: Schema.optional(Schema.String),
  one: Schema.optional(Schema.String),
  two: Schema.optional(Schema.String),
  few: Schema.optional(Schema.String),
  many: Schema.optional(Schema.String),
  other: Schema.String,
});
export type PluralText = Schema.Schema.Type<typeof PluralText>;

/** A message is either one template or a set of plural forms. */
export const MessageText = Schema.Union([Schema.String, PluralText]);
export type MessageText = Schema.Schema.Type<typeof MessageText>;

/** A locale-keyed record of message text. */
export const MessageTexts = Schema.Record(Schema.String, MessageText);
export type MessageTexts = Schema.Schema.Type<typeof MessageTexts>;

/**
 * A typed message definition.
 *
 * `params` is the Schema that validates `t(key, params)` and drives the inferred
 * parameter type. `texts` maps canonical BCP 47 locales to templates.
 */
export interface MessageDefinition<Fields extends Schema.Struct.Fields = Schema.Struct.Fields> {
  readonly params: Schema.Struct<Fields>;
  readonly texts: Readonly<Record<string, MessageText>>;
  readonly plural: boolean;
}

/**
 * The type-erased view used by dictionaries and translators.
 *
 * Concrete definitions keep their exact `Fields`; the erased form only needs a
 * service-free decoder, so an ordinary Struct always satisfies it.
 */
export interface AnyMessageDefinition {
  readonly params: Schema.ConstraintDecoder<unknown, never> & {
    readonly fields: Schema.Struct.Fields;
  };
  readonly texts: Readonly<Record<string, MessageText>>;
  readonly plural: boolean;
}

export type Messages = Readonly<Record<string, AnyMessageDefinition>>;
export type ParamsOf<Definition extends AnyMessageDefinition> = Schema.Schema.Type<
  Definition["params"]
>;

export interface MessageOptions<Fields extends Schema.Struct.Fields> {
  /** Field schemas for the values interpolated into the template. */
  readonly params: Fields;
  readonly texts: Readonly<Record<string, string>>;
}

export interface PluralMessageOptions<Fields extends Schema.Struct.Fields> {
  /** Field schemas besides the automatic `count: number`. */
  readonly params: Fields;
  readonly texts: Readonly<Record<string, PluralText>>;
}

const placeholderPattern = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

const placeholdersOf = (text: string): ReadonlyArray<string> =>
  Array.from(text.matchAll(placeholderPattern), (match) => match[1]).filter(
    (name): name is string => name !== undefined,
  );

const definitionError = (key: string, detail: string): Error =>
  new Error(
    `Invalid i18n message "${key}": ${detail}. ` +
      "Use canonical BCP 47 locale keys and declare every {placeholder} in params.",
  );

const assertText = (
  key: string,
  locale: string,
  text: string,
  fields: ReadonlySet<string>,
): void => {
  if (text.length === 0) throw definitionError(key, `empty text for ${locale}`);
  for (const name of placeholdersOf(text)) {
    if (!fields.has(name)) {
      throw definitionError(key, `placeholder {${name}} is not declared in params`);
    }
  }
};

const assertTexts = (
  key: string,
  texts: Readonly<Record<string, MessageText>>,
  fields: ReadonlySet<string>,
  plural: boolean,
): void => {
  const locales = Object.keys(texts);
  if (locales.length === 0) throw definitionError(key, "at least one locale is required");
  for (const locale of locales) {
    const canonical = normalizeLocale(locale);
    if (Option.isNone(canonical)) throw definitionError(key, `invalid locale "${locale}"`);
    if (canonical.value !== locale) {
      throw definitionError(key, `locale "${locale}" must be written as "${canonical.value}"`);
    }
    const text = texts[locale];
    if (text === undefined) continue;
    if (Predicate.isString(text)) {
      if (plural) throw definitionError(key, `plural text for ${locale} must use plural forms`);
      assertText(key, locale, text, fields);
      continue;
    }
    if (!plural) {
      throw definitionError(key, `non-plural text for ${locale} cannot use plural forms`);
    }
    for (const category of ["zero", "one", "two", "few", "many", "other"] as const) {
      const form = text[category];
      if (form !== undefined) assertText(key, `${locale}/${category}`, form, fields);
    }
  }
};

const validateDefinition = (key: string, definition: AnyMessageDefinition): void => {
  const fields = new Set(Object.keys(definition.params.fields));
  assertTexts(key, definition.texts, fields, definition.plural);
};

/** Defines a single-template message with Schema-typed parameters. */
export const message = <const Fields extends Schema.Struct.Fields>(
  options: MessageOptions<Fields>,
): MessageDefinition<Fields> => {
  const texts: Readonly<Record<string, MessageText>> = options.texts;
  assertTexts("message", texts, new Set(Object.keys(options.params)), false);
  return {
    params: Schema.Struct(options.params),
    texts,
    plural: false,
  };
};

/** Defines a plural message, adding the required `count: number` parameter. */
export function plural<const Fields extends Schema.Struct.Fields>(
  options: PluralMessageOptions<Fields>,
): MessageDefinition<{ readonly count: typeof Schema.Finite } & Fields> {
  const fields = { count: Schema.Finite, ...options.params };
  const texts: Readonly<Record<string, MessageText>> = options.texts;
  assertTexts("plural", texts, new Set(Object.keys(fields)), true);
  return {
    params: Schema.Struct(fields),
    texts,
    plural: true,
  };
}

/**
 * Groups message definitions into a dictionary and validates every template.
 *
 * The returned object keeps each definition's parameter type, so
 * `Translator<typeof messages>` gives `t` a per-key parameter signature.
 */
export const defineMessages = <const Dictionary extends Messages>(
  dictionary: Dictionary,
): Dictionary => {
  for (const [key, definition] of Object.entries(dictionary)) {
    validateDefinition(key, definition);
  }
  return dictionary;
};

/** Every canonical locale present anywhere in a dictionary. */
export const availableLocales = (dictionary: Messages): ReadonlyArray<string> => {
  const locales = new Set<string>();
  for (const definition of Object.values(dictionary)) {
    for (const locale of Object.keys(definition.texts)) {
      const canonical = normalizeLocale(locale);
      if (Option.isSome(canonical)) locales.add(canonical.value);
    }
  }
  return [...locales].sort();
};
