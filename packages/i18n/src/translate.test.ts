import { DateTime, Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { defineMessages, message, plural, type Messages } from "./dictionary";
import { formatDateTime, formatNumber } from "./format";
import { createTranslator } from "./translate";

const dictionary = defineMessages({
  greeting: message({
    params: { name: Schema.String },
    texts: {
      en: "Hello, {name}!",
      de: "Hallo, {name}!",
      "fr-CA": "Bonjour, {name}!",
      "ar-EG": "مرحبا، {name}!",
    },
  }),
  help: message({
    params: {},
    texts: { en: "Open help" },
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
  status: message({
    params: { count: Schema.Finite, when: Schema.DateTimeUtc },
    texts: { "de-DE": "{count} at {when}" },
  }),
  optionalName: message({
    params: { name: Schema.optional(Schema.String) },
    texts: { en: "Hi {name}!" },
  }),
});

describe("translation fallback", () => {
  it("falls back from a regional tag to its language", () => {
    const translator = createTranslator(dictionary, { locale: "de-AT" });
    const result = translator.translate("greeting", { name: "Ada" });
    expect(result.text).toBe("Hallo, Ada!");
    expect(result.locale).toBe("de");
    expect(result.requestedLocale).toBe("de-AT");
    expect(result.usedFallback).toBe(true);
    expect(result.missing).toBe(false);
  });

  it("uses an exact regional dictionary entry before its parent", () => {
    const translator = createTranslator(dictionary, { locale: "fr-CA" });
    expect(translator.t("greeting", { name: "Ada" })).toBe("Bonjour, Ada!");
    expect(translator.translate("greeting", { name: "Ada" }).locale).toBe("fr-CA");
  });

  it("falls back per key through the chain", () => {
    const translator = createTranslator(dictionary, { locale: "de-AT" });
    expect(translator.t("greeting", { name: "Ada" })).toBe("Hallo, Ada!");
    expect(translator.translate("help", {}).locale).toBe("en");
    expect(translator.missing).toEqual([]);
  });

  it("uses the default locale before English", () => {
    const translator = createTranslator(dictionary, {
      locale: "es-MX",
      fallbacks: ["fr-CA"],
    });
    const result = translator.translate("greeting", { name: "Ada" });
    expect(result.text).toBe("Bonjour, Ada!");
    expect(result.locale).toBe("fr-CA");
    expect(result.usedFallback).toBe(true);
  });

  it("returns the key and reports a missing translation", () => {
    const sparse: Messages = dictionary;
    const translator = createTranslator(sparse, { locale: "en" });
    const result = translator.translate("absent", {});
    expect(result.text).toBe("absent");
    expect(result.missing).toBe(true);
    expect(translator.missing).toEqual([
      {
        key: "absent",
        locale: "en",
        requestedLocale: "en",
        reason: "missing-key",
      },
    ]);
  });

  it("invokes the missing callback as well as the collector", () => {
    const seen: Array<string> = [];
    const sparse: Messages = dictionary;
    const translator = createTranslator(sparse, {
      locale: "en",
      onMissing: (missing) => seen.push(missing.key),
    });
    expect(translator.t("absent", {})).toBe("absent");
    expect(seen).toEqual(["absent"]);
  });

  it("reports invalid params instead of interpolating garbage", () => {
    const translator = createTranslator(dictionary, { locale: "en" });
    // @ts-expect-error - demonstrates the runtime Schema boundary
    const result = translator.translate("greeting", { name: 42 });
    expect(result.missing).toBe(true);
    expect(result.text).toBe("greeting");
    expect(translator.missing[0]?.reason).toBe("invalid-params");
  });

  it("reports a placeholder with no value", () => {
    const translator = createTranslator(dictionary, { locale: "en" });
    const result = translator.translate("optionalName", {});
    expect(result.text).toBe("Hi {name}!");
    expect(result.missing).toBe(true);
    expect(translator.missing[0]?.reason).toBe("invalid-params");
    expect(translator.missing[0]?.detail).toContain("name");
  });
});

describe("pluralization", () => {
  it("selects English one and other", () => {
    const translator = createTranslator(dictionary, { locale: "en" });
    expect(translator.t("items", { count: 1, name: "Ada" })).toBe("1 item for Ada");
    expect(translator.t("items", { count: 2, name: "Ada" })).toBe("2 items for Ada");
    expect(translator.missing).toEqual([]);
  });

  it("selects the CLDR categories for Russian", () => {
    const translator = createTranslator(dictionary, { locale: "ru-RU" });
    expect(translator.t("items", { count: 1, name: "Ada" })).toBe("1 предмет для Ada");
    expect(translator.t("items", { count: 2, name: "Ada" })).toBe("2 предмета для Ada");
    expect(translator.t("items", { count: 5, name: "Ada" })).toBe("5 предметов для Ada");
    expect(translator.t("items", { count: 21, name: "Ada" })).toBe("21 предмет для Ada");
    expect(translator.missing).toEqual([]);
  });

  it("formats plural counts with the locale's number separators", () => {
    const translator = createTranslator(dictionary, { locale: "en" });
    expect(translator.t("items", { count: 1234, name: "Ada" })).toBe("1,234 items for Ada");
  });
});

describe("typed values", () => {
  it("formats numbers and dates with the text locale and zone", () => {
    const when = DateTime.makeUnsafe("2024-06-15T20:00:00.000Z");
    const translator = createTranslator(dictionary, {
      locale: "de-DE",
      timeZone: "Asia/Tokyo",
    });
    const text = translator.t("status", { count: 1234.5, when });
    expect(text).toContain(formatNumber(1234.5, { locale: "de-DE" }));
    expect(text).toContain(formatDateTime(when, { locale: "de-DE", timeZone: "Asia/Tokyo" }));
  });

  it("carries RTL direction metadata from the actual locale", () => {
    const translator = createTranslator(dictionary, { locale: "ar-EG" });
    const result = translator.translate("greeting", { name: "Ada" });
    expect(result.text).toBe("مرحبا، Ada!");
    expect(result.direction).toBe("rtl");
    expect(translator.direction).toBe("rtl");
    expect(translator.metadata).toMatchObject({ language: "ar", direction: "rtl" });
  });

  it("exposes the resolved chain and available locales", () => {
    const translator = createTranslator(dictionary, { locale: "de-AT" });
    expect(translator.chain).toEqual(["de-AT", "de", "en"]);
    expect(translator.availableLocales).toEqual(["ar-EG", "de", "de-DE", "en", "fr-CA", "ru-RU"]);
  });
});
