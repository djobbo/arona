import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { TenantNotFound, TenantNotResolved } from "../errors";
import {
  resolveDiscordTenant,
  resolveSlackTenant,
  resolveTenant,
  tenantFromDiscord,
  tenantFromSlack,
  tenantKeyFor,
  withTenant,
} from "../resolver";
import { tenantKeyOf } from "../schema";
import { TenantScope } from "../scope";
import { TenantStore } from "../store";
import { testLayer } from "./support";

describe("platform context", () => {
  it("builds a guild context from a Discord guild and rejects direct messages", () => {
    expect(tenantFromDiscord({ guildId: "111", userId: "u1" })).toEqual(
      Option.some({
        platform: "discord",
        kind: "guild",
        externalId: "111",
        actor: "u1",
      }),
    );
    expect(tenantFromDiscord({})).toEqual(Option.none());
    expect(tenantFromDiscord({ guildId: "" })).toEqual(Option.none());
  });

  it("builds a workspace context from a Slack team", () => {
    expect(tenantFromSlack({ teamId: "T123", userId: "U1" })).toEqual(
      Option.some({
        platform: "slack",
        kind: "workspace",
        externalId: "T123",
        actor: "U1",
      }),
    );
    expect(tenantFromSlack({ teamId: undefined })).toEqual(Option.none());
  });

  it("derives a canonical key from a context", () => {
    const context = {
      platform: "slack",
      kind: "workspace",
      externalId: "T123",
      actor: "U1",
    } as const;
    expect(tenantKeyFor(context)).toBe("slack:workspace:T123");
  });
});

describe("tenant resolution", () => {
  it.effect("resolves the installed tenant for a Discord interaction", () =>
    Effect.gen(function* () {
      const store = yield* TenantStore;
      const installed = yield* store.install({
        platform: "discord",
        kind: "guild",
        externalId: "111",
        name: "Acme",
      });

      const resolved = yield* resolveDiscordTenant({ guildId: "111", userId: "u1" });
      expect(resolved.tenant.key).toBe(installed.tenant.key);
      expect(resolved.tenant.key).toBe(
        tenantKeyOf({ platform: "discord", kind: "guild", externalId: "111" }),
      );
      expect(resolved.tenant.name).toBe("Acme");
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("resolves the installed tenant for a Slack interaction", () =>
    Effect.gen(function* () {
      const store = yield* TenantStore;
      yield* store.install({ platform: "slack", kind: "workspace", externalId: "T123" });

      const resolved = yield* resolveSlackTenant({ teamId: "T123", userId: "U1" });
      expect(resolved.tenant.kind).toBe("workspace");
      expect(resolved.tenant.externalId).toBe("T123");
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("fails with a repair hint when a Discord context is a DM", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(resolveDiscordTenant({ userId: "u1" }));
      expect(error).toBeInstanceOf(TenantNotResolved);
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("never falls back when the tenant is not installed", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        resolveTenant({ platform: "discord", kind: "guild", externalId: "missing" }),
      );
      expect(error).toBeInstanceOf(TenantNotFound);
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("provides an isolated scope from the interaction context", () =>
    Effect.gen(function* () {
      const store = yield* TenantStore;
      yield* store.install({
        platform: "discord",
        kind: "guild",
        externalId: "111",
        name: "Acme",
        config: { brand: "acme", "checkout.enabled": true },
      });

      const observed = yield* withTenant(
        { platform: "discord", kind: "guild", externalId: "111", actor: "u1" },
        Effect.gen(function* () {
          const scope = yield* TenantScope;
          return {
            externalId: scope.tenant.externalId,
            subject: scope.subject,
            brand: scope.configString("brand"),
            checkout: scope.configBoolean("checkout.enabled"),
            missing: scope.configString("absent"),
          };
        }),
      );

      expect(observed.externalId).toBe("111");
      expect(observed.subject).toBe("u1");
      expect(observed.brand).toEqual(Option.some("acme"));
      expect(observed.checkout).toEqual(Option.some(true));
      expect(observed.missing).toEqual(Option.none());
    }).pipe(Effect.provide(testLayer())),
  );
});
