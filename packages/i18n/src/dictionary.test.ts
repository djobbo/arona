import { Schema } from "effect";
import { describe, expect, expectTypeOf, it } from "@effect/vitest";
import { availableLocales, defineMessages, message, plural, type ParamsOf } from "./dictionary";
import { createTranslator } from "./translate";

const dictionary = defineMessages({
  greeting: message({
    params: { name: Schema.String },
    texts: {
      en: "Hello, {name}!",
      "de-DE": "Hallo, {name}!",
      "ar-EG": "مرحبا، {name}!",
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
  onlyCount: plural({
    params: {},
    texts: {
      en: { one: "{count} item", other: "{count} items" },
    },
  }),
  welcome: message({
    params: {},
    texts: { en: "Welcome" },
  }),
});

describe("dictionary definitions", () => {
  it("reports every canonical locale used by the dictionary", () => {
    expect(availableLocales(dictionary)).toEqual(["ar-EG", "de-DE", "en", "ru-RU"]);
  });

  it("validates params with the declared Schema", () => {
    expect(Schema.decodeSync(dictionary.greeting.params)({ name: "Ada" })).toEqual({
      name: "Ada",
    });
    expect(() => Schema.decodeUnknownSync(dictionary.greeting.params)({})).toThrow();
    expect(() => Schema.decodeUnknownSync(dictionary.items.params)({ name: "Ada" })).toThrow();
    expect(Schema.decodeSync(dictionary.items.params)({ name: "Ada", count: 2 })).toEqual({
      name: "Ada",
      count: 2,
    });
  });

  it("rejects undeclared placeholders at definition time", () => {
    expect(() =>
      message({
        params: { name: Schema.String },
        texts: { en: "Hello, {nombre}!" },
      }),
    ).toThrow(/not declared in params/);
  });

  it("rejects non-canonical locale keys at definition time", () => {
    expect(() =>
      message({
        params: { name: Schema.String },
        texts: { "en-us": "Hello, {name}!" },
      }),
    ).toThrow(/must be written as "en-US"/);
  });
});

describe("typed parameters", () => {
  it("types t per message key", () => {
    const translator = createTranslator(dictionary, { locale: "en" });

    expectTypeOf(translator.t("greeting", { name: "Ada" })).toEqualTypeOf<string>();
    expectTypeOf(translator.t("items", { count: 2, name: "Ada" })).toEqualTypeOf<string>();
    expectTypeOf<ParamsOf<typeof dictionary.items>>().toEqualTypeOf<{
      readonly count: number;
      readonly name: string;
    }>();

    // @ts-expect-error - name is required
    translator.t("greeting", {});
    // @ts-expect-error - name must be a string
    translator.t("greeting", { name: 42 });
    // @ts-expect-error - plural messages require count
    translator.t("items", { name: "Ada" });
  });

  it("uses the declared schema at the runtime boundary", () => {
    const translator = createTranslator(dictionary, { locale: "en" });
    // @ts-expect-error - name must be a string; the schema reports the failure.
    const invalid = translator.translate("greeting", { name: 42 });
    expect(invalid.missing).toBe(true);
    expect(translator.missing).toHaveLength(1);
    expect(translator.missing[0]?.reason).toBe("invalid-params");
  });
});
