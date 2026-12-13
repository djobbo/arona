/**
 * Typed localization for Arona chat bots.
 *
 * Dictionaries are data: message parameters are `Schema` structs, templates are
 * locale-keyed, and plural forms use the CLDR categories `Intl.PluralRules`
 * returns. Locale resolution understands Discord, Slack, and Telegram payload
 * fields, layered under per-user and per-tenant overrides. The component helper
 * renders neutral markup as only the formatting a target platform supports.
 */
export {
  availableLocales,
  defineMessages,
  message,
  plural,
  MessageText,
  MessageTexts,
  PluralCategory,
  PluralText,
  type AnyMessageDefinition,
  type MessageDefinition,
  type MessageOptions,
  type Messages,
  type ParamsOf,
  type PluralMessageOptions,
} from "./dictionary";

export {
  directionOf,
  fallbackChain,
  localeMetadata,
  localeMetadataOrEnglish,
  normalizeLocale,
  LocaleMetadata,
  TextDirection,
  type FallbackOptions,
} from "./locale";

export {
  fromDiscord,
  fromSlack,
  fromTelegram,
  manualLocale,
  resolveLocale,
  resolveLocaleNow,
  LocaleContext,
  LocalePlatform,
  LocaleSource,
  ResolvedLocale,
  type DiscordLocaleInput,
  type ResolveOptions,
  type SlackLocaleInput,
  type TelegramLocaleInput,
} from "./resolve";

export {
  formatCurrency,
  formatDate,
  formatDateTime,
  formatDateTimeWith,
  formatList,
  formatNumber,
  formatPercent,
  formatTime,
  isValidTimeZone,
  type FormatDateOptions,
  type FormatDateTimeOptions,
  type FormatNumberOptions,
  type FormatTimeOptions,
} from "./format";

export {
  InvalidLocale,
  layerMemory,
  LocaleStore,
  make as makeLocaleStore,
  type LocaleStoreSeed,
  type LocaleStoreShape,
} from "./store";

export {
  createTranslator,
  createTranslatorFor,
  makeMissingKeyCollector,
  MissingKey,
  MissingReason,
  TranslationResult,
  type MissingKeyCollector,
  type Translator,
  type TranslatorOptions,
} from "./translate";

export { renderMarkup, TextPlatform } from "./markup";

export { localizeResult, localizedText, LocalizedText } from "./component";
