import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { ComponentNotRegistered } from "../errors";
import { tenantKeyOf } from "../schema";
import { TenantScope } from "../scope";
import { TenantStore } from "../store";
import { withTenant } from "../resolver";
import { installGuild, testLayer } from "./support";

const guild = (externalId: string) =>
  ({
    platform: "discord",
    kind: "guild",
    externalId,
    actor: "u1",
  }) as const;

describe("tenant isolation", () => {
  it.effect("scopes config, flags, components, and secrets to one tenant", () =>
    Effect.gen(function* () {
      const store = yield* TenantStore;
      const acme = yield* store.install({
        platform: "discord",
        kind: "guild",
        externalId: "acme",
        config: { brand: "Acme", "checkout.enabled": true },
        flags: {
          checkout: {
            key: "checkout",
            enabled: true,
            allow: ["u1"],
            updatedAt: 1,
          },
        },
        components: {
          "acme-dashboard": { enabled: true, registeredAt: 1 },
        },
        secrets: {
          token: { provider: "env", name: "ACME_TOKEN" },
        },
      });
      const globex = yield* store.install({
        platform: "discord",
        kind: "guild",
        externalId: "globex",
        config: { brand: "Globex", "checkout.enabled": false },
        flags: {
          checkout: { key: "checkout", enabled: false, updatedAt: 2 },
        },
        components: {
          "globex-dashboard": { enabled: true, registeredAt: 2 },
        },
      });

      const acmeView = yield* withTenant(
        guild("acme"),
        Effect.gen(function* () {
          const scope = yield* TenantScope;
          return {
            brand: scope.configString("brand"),
            checkout: scope.configBoolean("checkout.enabled"),
            flag: scope.flag("checkout"),
            dashboard: scope.component("acme-dashboard"),
            foreign: scope.component("globex-dashboard"),
            token: scope.secret("token"),
          };
        }),
      );

      expect(acmeView.brand).toEqual(Option.some("Acme"));
      expect(acmeView.checkout).toEqual(Option.some(true));
      expect(acmeView.flag).toEqual(
        Option.some({ key: "checkout", enabled: true, reason: "allow" }),
      );
      expect(acmeView.dashboard).toEqual(Option.some({ enabled: true, registeredAt: 1 }));
      expect(acmeView.foreign).toEqual(Option.none());
      expect(acmeView.token).toEqual(Option.some({ provider: "env", name: "ACME_TOKEN" }));

      const globexView = yield* withTenant(
        guild("globex"),
        Effect.gen(function* () {
          const scope = yield* TenantScope;
          return {
            brand: scope.configString("brand"),
            checkout: scope.configBoolean("checkout.enabled"),
            flag: scope.flag("checkout"),
            dashboard: scope.component("globex-dashboard"),
            foreign: scope.component("acme-dashboard"),
            token: scope.secret("token"),
          };
        }),
      );

      expect(globexView.brand).toEqual(Option.some("Globex"));
      expect(globexView.checkout).toEqual(Option.some(false));
      expect(globexView.flag).toEqual(
        Option.some({ key: "checkout", enabled: false, reason: "disabled" }),
      );
      expect(globexView.dashboard).toEqual(Option.some({ enabled: true, registeredAt: 2 }));
      expect(globexView.foreign).toEqual(Option.none());
      expect(globexView.token).toEqual(Option.none());

      expect(acme.tenant.key).not.toBe(globex.tenant.key);
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("nests scopes without leaking the outer tenant", () =>
    Effect.gen(function* () {
      const store = yield* TenantStore;
      yield* store.install({
        platform: "discord",
        kind: "guild",
        externalId: "acme",
        config: { brand: "Acme" },
      });
      yield* store.install({
        platform: "discord",
        kind: "guild",
        externalId: "globex",
        config: { brand: "Globex" },
      });

      const result = yield* withTenant(
        guild("acme"),
        Effect.gen(function* () {
          const outer = yield* TenantScope;
          const inner = yield* withTenant(
            guild("globex"),
            Effect.map(TenantScope, (scope) => scope.configString("brand")),
          );
          const restored = yield* TenantScope;
          return {
            outer: outer.configString("brand"),
            inner,
            restored: restored.configString("brand"),
          };
        }),
      );

      expect(result.outer).toEqual(Option.some("Acme"));
      expect(result.inner).toEqual(Option.some("Globex"));
      expect(result.restored).toEqual(Option.some("Acme"));
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("fails a component lookup instead of falling back", () =>
    Effect.gen(function* () {
      const store = yield* TenantStore;
      yield* installGuild(store, "acme");

      const error = yield* withTenant(
        guild("acme"),
        Effect.gen(function* () {
          const scope = yield* TenantScope;
          return yield* Effect.flip(scope.requireComponent("checkout"));
        }),
      );

      expect(error).toBeInstanceOf(ComponentNotRegistered);
      if (error instanceof ComponentNotRegistered) {
        expect(error.component).toBe("checkout");
        expect(error.key).toBe(
          tenantKeyOf({ platform: "discord", kind: "guild", externalId: "acme" }),
        );
      }
    }).pipe(Effect.provide(testLayer())),
  );
});
