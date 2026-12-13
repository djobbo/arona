import { Option } from "effect";
import { describe, expect, it } from "@effect/vitest";
import fc from "fast-check";
import { directionOf, fallbackChain, localeMetadata, normalizeLocale } from "./locale";
import { fromDiscord, fromSlack, fromTelegram, manualLocale, resolveLocaleNow } from "./resolve";

describe("locale normalization", () => {
  it("canonicalizes valid tags and rejects invalid ones", () => {
    expect(Option.getOrUndefined(normalizeLocale("en-us"))).toBe("en-US");
    expect(Option.getOrUndefined(normalizeLocale("pt-br"))).toBe("pt-BR");
    expect(Option.isNone(normalizeLocale("not_a_locale"))).toBe(true);
    expect(Option.isNone(normalizeLocale(""))).toBe(true);
  });

  it("reports locale metadata and text direction", () => {
    const arabic = localeMetadata("ar-EG");
    expect(Option.getOrUndefined(arabic)).toEqual({
      locale: "ar-EG",
      language: "ar",
      script: "Arab",
      region: "EG",
      direction: "rtl",
    });
    expect(directionOf("he-IL")).toBe("rtl");
    expect(directionOf("fa")).toBe("rtl");
    expect(directionOf("ku-Latn")).toBe("ltr");
    expect(directionOf("en-US")).toBe("ltr");
    expect(directionOf("not_a_locale")).toBe("ltr");
  });
});

describe("fallback chain", () => {
  it("walks from the requested tag to its language and then English", () => {
    expect(fallbackChain("de-AT")).toEqual(["de-AT", "de", "en"]);
    expect(fallbackChain("zh-Hant-TW")).toEqual(["zh-Hant-TW", "zh-Hant", "zh", "en"]);
    expect(fallbackChain("en-GB")).toEqual(["en-GB", "en"]);
  });

  it("places explicit fallbacks and the default before English", () => {
    expect(
      fallbackChain("nl-BE", {
        fallbacks: ["fr", "de-DE"],
        defaultLocale: "es-MX",
      }),
    ).toEqual(["nl-BE", "nl", "fr", "de-DE", "de", "es-MX", "es", "en"]);
  });

  it("removes invalid candidates and duplicates without reordering", () => {
    expect(
      fallbackChain("fr-CA", {
        fallbacks: ["fr", "not_a_locale", "fr-CA", "en-US"],
      }),
    ).toEqual(["fr-CA", "fr", "en-US", "en"]);
  });

  it("can omit the universal English fallback", () => {
    expect(fallbackChain("de-AT", { includeEnglish: false })).toEqual(["de-AT", "de"]);
  });

  it("is deterministic for arbitrary requested tags and fallbacks", () => {
    fc.assert(
      fc.property(
        fc.string(),
        fc.array(fc.string(), { maxLength: 6 }),
        fc.array(fc.string(), { maxLength: 4 }),
        (requested, fallbacks, preferred) => {
          const fallbackOptions = {
            fallbacks,
            ...(preferred[0] === undefined ? {} : { defaultLocale: preferred[0] }),
          };
          const first = fallbackChain(requested, fallbackOptions);
          const second = fallbackChain(requested, fallbackOptions);
          expect(second).toEqual(first);
          expect(new Set(first).size).toBe(first.length);
          for (const locale of first) {
            expect(Option.isSome(normalizeLocale(locale))).toBe(true);
          }
          if (first.length > 0) expect(first[first.length - 1]).toBe("en");
        },
      ),
    );
  });
});

describe("platform locale contexts", () => {
  it("maps Discord interaction and guild locales", () => {
    const context = fromDiscord({
      tenantId: "guild-1",
      userId: "user-1",
      interactionLocale: "de-AT",
      guildLocale: "fr",
    });
    expect(context).toMatchObject({
      platform: "discord",
      tenantId: "guild-1",
      userId: "user-1",
      userLocale: "de-AT",
      spaceLocale: "fr",
    });

    const resolved = resolveLocaleNow(context);
    expect(resolved.requestedLocale).toBe("de-AT");
    expect(resolved.source).toBe("platform-user");
    expect(resolved.chain).toEqual(["de-AT", "de", "en"]);
  });

  it("maps Slack user and workspace locales", () => {
    const context = fromSlack({
      userId: "U1",
      userLocale: "es-MX",
      workspaceLocale: "en-GB",
    });
    expect(resolveLocaleNow(context)).toMatchObject({
      requestedLocale: "es-MX",
      source: "platform-user",
    });
  });

  it("maps Telegram language codes", () => {
    const context = fromTelegram({ userId: "42", languageCode: "pt-br" });
    expect(context).toMatchObject({ platform: "telegram", userLocale: "pt-br" });
    expect(resolveLocaleNow(context).requestedLocale).toBe("pt-BR");
  });

  it("prefers explicit locale over platform hints", () => {
    const context = fromDiscord({
      interactionLocale: "de-AT",
      guildLocale: "fr",
    });
    const explicit = manualLocale("ja-JP", { tenantId: "guild-1" });
    expect(resolveLocaleNow({ ...context, explicitLocale: explicit.explicitLocale })).toMatchObject(
      {
        requestedLocale: "ja-JP",
        source: "explicit",
      },
    );
  });

  it("orders user override, tenant override, preferences, then platform hints", () => {
    const context = {
      ...fromDiscord({ interactionLocale: "de-AT", guildLocale: "fr" }),
      preferredLocales: ["it-IT"],
    };
    expect(
      resolveLocaleNow(context, { overrides: { user: "pt-BR", tenant: "es-ES" } }).source,
    ).toBe("user");
    expect(resolveLocaleNow(context, { overrides: { tenant: "es-ES" } }).source).toBe("tenant");
    expect(resolveLocaleNow(context).source).toBe("preferred");
    expect(resolveLocaleNow(fromDiscord({ interactionLocale: "de-AT" })).source).toBe(
      "platform-user",
    );
    expect(resolveLocaleNow(fromDiscord({ guildLocale: "fr" })).source).toBe("platform-space");
  });

  it("falls back to the default and then English for invalid hints", () => {
    const resolved = resolveLocaleNow(fromDiscord({ interactionLocale: "not_a_locale" }), {
      defaultLocale: "en-GB",
    });
    expect(resolved.source).toBe("default");
    expect(resolved.requestedLocale).toBe("en-GB");
    expect(resolved.chain).toEqual(["en-GB", "en"]);

    const empty = resolveLocaleNow({ platform: "manual" });
    expect(empty.requestedLocale).toBe("en");
    expect(empty.chain).toEqual(["en"]);
  });
});
