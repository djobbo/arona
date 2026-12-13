# @arona/i18n

Typed localization for Arona chat bots.

## Why

A chat bot does not have one locale. Discord sends an interaction locale and a
guild locale, Slack sends a user and workspace locale, and Telegram sends a
`language_code`. A tenant or a user can override all of them, and the same
message has to collapse to a safe string for the platform that will display it.

`@arona/i18n` keeps that work in one place:

- dictionaries are typed with `Schema`, so `t("welcome", { name })` is checked
  at compile time and at the runtime boundary;
- locale resolution knows Discord, Slack, and Telegram payload shapes and can
  layer per-user and per-tenant overrides from a `LocaleStore`;
- fallback is per key, so one untranslated message does not force the whole
  interaction into English;
- plural forms use `Intl.PluralRules` and number, date, and time formatting use
  `Intl` with an explicit time zone;
- the component helper renders neutral markup as Discord markdown, Slack
  mrkdwn, Telegram HTML, or plain text, never leaking another platform's
  syntax.

No i18n dependency is required; the package uses `Intl` and Effect.

## Quick start

```ts
import { Schema } from "effect";
import { createTranslator, defineMessages, localizedText, message, plural } from "@arona/i18n";

const messages = defineMessages({
  welcome: message({
    params: { name: Schema.String },
    texts: {
      en: "Welcome, [[b]]{name}[[/b]]!",
      de: "Willkommen, [[b]]{name}[[/b]]!",
    },
  }),
  items: plural({
    params: { name: Schema.String },
    texts: {
      en: {
        one: "{count} item for {name}",
        other: "{count} items for {name}",
      },
      "ru-RU": {
        one: "{count} предмет для {name}",
        few: "{count} предмета для {name}",
        many: "{count} предметов для {name}",
        other: "{count} предмета для {name}",
      },
    },
  }),
});

const t = createTranslator(messages, {
  locale: "de-AT",
  timeZone: "Europe/Berlin",
});

t.t("welcome", { name: "Ada" }); // "Willkommen, Ada!"
t.t("items", { count: 1, name: "Ada" }); // "1 item for Ada" (English fallback)
```

`de-AT` has no dictionary entry, so the chain is `de-AT`, `de`, `en`. The German
entry wins and no missing key is reported.

## Dictionary workflow

1. Define each message with `message` or `plural`.
2. Declare every interpolated value in `params` with a `Schema` field. A
   placeholder that is not declared throws while the dictionary is built.
3. Use canonical BCP 47 locale keys (`en-US`, `pt-BR`, `zh-Hant-TW`). A key such
   as `en-us` throws with the canonical spelling in the message.
4. Add locales as the translations arrive. `availableLocales(messages)` reports
   every canonical locale currently present.
5. Call `defineMessages({ ... })` to validate the grouped dictionary once.

```ts
const account = defineMessages({
  deleted: message({
    params: { name: Schema.String },
    texts: { en: "{name}'s account was deleted." },
  }),
  onlyCount: plural({
    params: {},
    texts: {
      en: { one: "{count} item", other: "{count} items" },
    },
  }),
});

t.t("deleted", { name: "Ada" });
t.t("onlyCount", { count: 2 });
```

`plural` adds `count: number` automatically. Its forms follow the CLDR
categories returned by `Intl.PluralRules`; `other` is required and is the
fallback when a language has no more specific form.

Typed parameters are checked by TypeScript:

```ts
t.t("welcome", { name: "Ada" }); // ok
// t.t("welcome", {});           // compile error: name is missing
// t.t("welcome", { name: 1 });  // compile error: name must be a string
```

At runtime the same `params` Schema validates the values. Invalid params produce
a missing-key record instead of interpolating `undefined` or a raw object.

## Locale resolution

Platform helpers map the fields a bot already receives onto one context:

```ts
import {
  createTranslatorFor,
  fromDiscord,
  fromSlack,
  fromTelegram,
  LocaleStore,
  layerMemory,
  resolveLocale,
} from "@arona/i18n";
import { Effect } from "effect";

const context = fromDiscord({
  tenantId: "guild-1",
  userId: "user-1",
  interactionLocale: "de-AT",
  guildLocale: "en-GB",
});

const program = Effect.gen(function* () {
  const resolved = yield* resolveLocale(context);
  const t = yield* createTranslatorFor(messages, context, {
    timeZone: "Europe/Berlin",
  });
  return { resolved, welcome: t.t("welcome", { name: "Ada" }) };
});

Effect.runSync(program.pipe(Effect.provide(layerMemory())));
```

Discord maps `interaction.locale` to the user locale and
`guild_locale`/`guild.locale` to the space locale. Slack maps `user.locale` and
`workspaceLocale`. Telegram maps `from.language_code` to the user locale.

Resolution precedence is:

1. explicit call-site locale (`manualLocale` or `explicitLocale`);
2. the user's stored override;
3. the tenant's stored override;
4. ordered `preferredLocales`;
5. the platform user locale;
6. the platform space (guild/workspace) locale;
7. `defaultLocale`;
8. English.

The rest of the chain is deterministic: a requested `zh-Hant-TW` expands to
`zh-Hant-TW`, `zh-Hant`, `zh`, then the configured fallbacks, then `en`.
Invalid tags are ignored rather than throwing.

### Overrides

```ts
const program = Effect.gen(function* () {
  const store = yield* LocaleStore;
  yield* store.setTenant("guild-1", "de-DE");
  yield* store.setUser("guild-1", "user-1", "fr-CA");

  const resolved = yield* resolveLocale(
    fromSlack({ tenantId: "guild-1", userId: "user-1", userLocale: "en-US" }),
  );
  return resolved; // requested fr-CA, source "user"
}).pipe(Effect.provide(layerMemory()));
```

`layerMemory()` is the in-memory adapter. The `LocaleStoreShape` interface is
small enough to back with a database or KV store: `tenant`, `user`, `setTenant`,
`setUser`, `clearTenant`, and `clearUser`. Invalid tags fail with the typed
`InvalidLocale` error.

## Formatting

```ts
import { DateTime } from "effect";
import { formatCurrency, formatDate, formatNumber, formatTime } from "@arona/i18n";

const when = DateTime.makeUnsafe("2024-01-01T20:00:00.000Z");

formatNumber(1234.5, { locale: "de-DE" }); // "1.234,5"
formatCurrency(1234.5, { locale: "en-US", currency: "USD" }); // "$1,234.50"
formatDate(when, { locale: "en-US", timeZone: "UTC" }); // "Jan 1, 2024"
formatTime(when, { locale: "en-US", timeZone: "Asia/Tokyo" }); // "5:00 AM"
formatDate(when, { locale: "en-US", timeZone: "Asia/Tokyo" }); // "Jan 2, 2024"
```

Date and time formatters default to UTC. Pass the user's IANA zone explicitly;
`isValidTimeZone` checks a tag before using it. When a `DateTime` or `Date` value
is interpolated with `{placeholder}`, the translator formats it with the
translator's `timeZone`.

## Component helper and platform formatting

Dictionaries use neutral markup, not platform syntax:

| Neutral markup                     | Discord              | Slack           | Telegram         | Plain                 |
| ---------------------------------- | -------------------- | --------------- | ---------------- | --------------------- |
| `[[b]]x[[/b]]`                     | `**x**`              | `*x*`           | `<b>x</b>`       | `x`                   |
| `[[i]]x[[/i]]`                     | `*x*`                | `_x_`           | `<i>x</i>`       | `x`                   |
| `[[u]]x[[/u]]`                     | `__x__`              | `x`             | `<u>x</u>`       | `x`                   |
| `[[s]]x[[/s]]`                     | `~~x~~`              | `~x~`           | `<s>x</s>`       | `x`                   |
| `[[code]]x[[/code]]`               | `` `x` ``            | `` `x` ``       | `<code>x</code>` | `x`                   |
| `[[link=https://e.dev]]x[[/link]]` | `[x](https://e.dev)` | `<https://e.dev | x>`              | `<a href="...">x</a>` | `x` |

Unsupported tags are removed while their content is preserved, and unknown
tags are stripped. Telegram content is HTML-escaped. Use the component helper in
an Arona view:

```ts
const welcome = localizedText(t, "welcome", { name: "Ada" }, "slack");
welcome.text; // "*Ada*" wrapped by the translated sentence
welcome.direction; // "ltr" or "rtl"
welcome.locale; // the locale that actually supplied the text
```

`direction` comes from `Intl.Locale` and the RTL script/language tables, so an
Arabic or Hebrew render can set the platform's right-to-left flag without
re-parsing the locale.

## Missing keys

Every translator collects missing translations:

```ts
const t = createTranslator(messages, { locale: "fr" });
const result = t.translate("welcome", { name: "Ada" });

result.text; // "welcome" (the key) when nothing in the chain matched
result.locale; // the fallback locale that supplied the text
result.usedFallback; // true when result.locale differs from the requested one
result.missing; // true when no template matched or params were invalid
t.missing; // ReadonlyArray<{ key, locale, requestedLocale, reason, detail? }>
```

`onMissing` forwards the same record to logs or a translation dashboard. Reasons
are `missing-key`, `missing-plural-form`, and `invalid-params`.

Fallback is per key. One dictionary can have a fully translated German
`welcome` and an English-only `help`; a German user gets both without a missing
report.

## API surface

`defineMessages`, `message`, `plural`, `availableLocales`; `createTranslator`,
`createTranslatorFor`, `Translator`, `MissingKey`, `MissingKeyCollector`;
`resolveLocale`, `resolveLocaleNow`, `fromDiscord`, `fromSlack`, `fromTelegram`,
`manualLocale`, `fallbackChain`; `LocaleStore`, `layerMemory`, `InvalidLocale`;
`formatNumber`, `formatCurrency`, `formatPercent`, `formatDate`, `formatTime`,
`formatDateTime`, `formatDateTimeWith`, `formatList`, `isValidTimeZone`;
`renderMarkup`, `localizedText`, `localizeResult`, `LocalizedText`;
`normalizeLocale`, `localeMetadata`, `directionOf`.
