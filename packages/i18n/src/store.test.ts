import { Effect, Option } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { defineMessages, message } from "./dictionary";
import { fromDiscord } from "./resolve";
import { resolveLocale } from "./resolve";
import { InvalidLocale, layerMemory, LocaleStore } from "./store";
import { createTranslatorFor } from "./translate";

const dictionary = defineMessages({
  hello: message({
    params: {},
    texts: { en: "Hello", de: "Hallo", fr: "Bonjour" },
  }),
});

describe("locale store", () => {
  it.effect("stores and clears tenant and user overrides", () =>
    Effect.gen(function* () {
      const store = yield* LocaleStore;

      yield* store.setTenant("tenant-1", "de-DE");
      yield* store.setUser("tenant-1", "user-1", "fr-ca");

      expect(Option.getOrUndefined(yield* store.tenant("tenant-1"))).toBe("de-DE");
      expect(Option.getOrUndefined(yield* store.user("tenant-1", "user-1"))).toBe("fr-CA");

      yield* store.clearUser("tenant-1", "user-1");
      expect(Option.isNone(yield* store.user("tenant-1", "user-1"))).toBe(true);

      yield* store.clearTenant("tenant-1");
      expect(Option.isNone(yield* store.tenant("tenant-1"))).toBe(true);
    }).pipe(Effect.provide(layerMemory())),
  );

  it.effect("rejects invalid locale tags with a typed error", () =>
    Effect.gen(function* () {
      const store = yield* LocaleStore;
      const error = yield* Effect.flip(store.setTenant("tenant-1", "not_a_locale"));
      expect(error).toBeInstanceOf(InvalidLocale);
      expect(error.locale).toBe("not_a_locale");
    }).pipe(Effect.provide(layerMemory())),
  );

  it.effect("accepts seeded overrides", () =>
    Effect.gen(function* () {
      const store = yield* LocaleStore;
      expect(Option.getOrUndefined(yield* store.tenant("tenant-1"))).toBe("ja-JP");
      expect(Option.getOrUndefined(yield* store.user("tenant-1", "user-1"))).toBe("pt-BR");
    }).pipe(
      Effect.provide(
        layerMemory({
          tenants: { "tenant-1": "ja-jp" },
          users: [{ tenantId: "tenant-1", userId: "user-1", locale: "pt-br" }],
        }),
      ),
    ),
  );
});

describe("locale resolution with overrides", () => {
  it.effect("prefers a user override over platform and tenant hints", () =>
    Effect.gen(function* () {
      const store = yield* LocaleStore;
      yield* store.setTenant("guild-1", "de-DE");
      yield* store.setUser("guild-1", "user-1", "fr-CA");

      const resolved = yield* resolveLocale(
        fromDiscord({
          tenantId: "guild-1",
          userId: "user-1",
          interactionLocale: "de-AT",
          guildLocale: "en-GB",
        }),
      );

      expect(resolved.source).toBe("user");
      expect(resolved.requestedLocale).toBe("fr-CA");
      expect(resolved.chain).toEqual(["fr-CA", "fr", "en"]);
    }).pipe(Effect.provide(layerMemory())),
  );

  it.effect("uses the tenant override when the user has none", () =>
    Effect.gen(function* () {
      const store = yield* LocaleStore;
      yield* store.setTenant("guild-1", "de-DE");

      const resolved = yield* resolveLocale(
        fromDiscord({
          tenantId: "guild-1",
          userId: "user-1",
          interactionLocale: "fr-CA",
        }),
      );

      expect(resolved.source).toBe("tenant");
      expect(resolved.requestedLocale).toBe("de-DE");
    }).pipe(Effect.provide(layerMemory())),
  );

  it.effect("keeps tenants isolated", () =>
    Effect.gen(function* () {
      const store = yield* LocaleStore;
      yield* store.setUser("guild-1", "user-1", "fr-CA");

      const other = yield* resolveLocale(
        fromDiscord({ tenantId: "guild-2", userId: "user-1", interactionLocale: "de-AT" }),
      );
      expect(other.source).toBe("platform-user");
      expect(other.requestedLocale).toBe("de-AT");
    }).pipe(Effect.provide(layerMemory())),
  );

  it.effect("builds a translator from stored overrides", () =>
    Effect.gen(function* () {
      const store = yield* LocaleStore;
      yield* store.setUser("guild-1", "user-1", "fr");

      const translator = yield* createTranslatorFor(
        dictionary,
        fromDiscord({ tenantId: "guild-1", userId: "user-1", interactionLocale: "de-AT" }),
      );

      expect(translator.t("hello", {})).toBe("Bonjour");
      expect(translator.source).toBe("user");
    }).pipe(Effect.provide(layerMemory())),
  );
});
