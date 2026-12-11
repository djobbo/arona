import { Schema } from "effect";
import type { Messages, ParamsOf } from "./dictionary";
import { renderMarkup, TextPlatform } from "./markup";
import type { TranslationResult, Translator } from "./translate";

/**
 * Localized text ready to hand to an Arona platform component.
 *
 * `text` already contains only the formatting the target platform supports;
 * `direction` lets the component set RTL layout metadata.
 */
export const LocalizedText = Schema.Struct({
  text: Schema.String,
  locale: Schema.String,
  direction: Schema.Literals(["ltr", "rtl"]),
  platform: TextPlatform,
  missing: Schema.Boolean,
});
export type LocalizedText = Schema.Schema.Type<typeof LocalizedText>;

/** Converts a translation result into platform-safe component text. */
export const localizeResult = (
  result: TranslationResult,
  platform: TextPlatform,
): LocalizedText => ({
  text: renderMarkup(result.text, platform),
  locale: result.locale,
  direction: result.direction,
  platform,
  missing: result.missing,
});

/**
 * The component helper: translate one key, then render its neutral markup with
 * only the formatting the target platform understands.
 *
 * ```ts
 * const { text, direction } = localizedText(t, "welcome", { name }, "slack");
 * ```
 */
export const localizedText = <Dictionary extends Messages, Key extends keyof Dictionary & string>(
  translator: Translator<Dictionary>,
  key: Key,
  params: ParamsOf<Dictionary[Key]>,
  platform: TextPlatform,
): LocalizedText => localizeResult(translator.translate(key, params), platform);
