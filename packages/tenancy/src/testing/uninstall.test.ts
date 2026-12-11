import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import { TenantNotFound, TenantNotResolved } from "../errors";
import { resolveTenant } from "../resolver";
import { SecretRef, tenantKeyOf } from "../schema";
import { TenantStore } from "../store";
import { makeStore, TEST_NOW } from "./support";

const externalId = "acme";

describe("install and uninstall lifecycle", () => {
  it.effect("removes tenant data but keeps the audit history", () =>
    Effect.gen(function* () {
      const store = yield* makeStore();
      const installed = yield* store.install({
        platform: "discord",
        kind: "guild",
        externalId,
        name: "Acme",
        actor: "installer",
      });
      const key = installed.tenant.key;

      yield* store.setConfigValue(key, "brand", "Acme", { actor: "admin" });
      yield* store.setFlag(
        key,
        { key: "checkout", enabled: true },
        { actor: "admin" },
      );
      yield* store.registerComponent(key, "acme-dashboard", {}, { actor: "admin" });
      yield* store.attachSecret(
        key,
        "token",
        { provider: "env", name: "ACME_TOKEN" },
        { actor: "admin" },
      );
      yield* store.uninstall(key, { actor: "admin" });

      expect(yield* store.get(key)).toEqual(Option.none());

      const error = yield* Effect.flip(
        resolveTenant({ platform: "discord", kind: "guild", externalId }).pipe(
          Effect.provideService(TenantStore, store),
        ),
      );
      expect(error).toBeInstanceOf(TenantNotFound);

      const history = yield* store.audit(key);
      expect(history.entries.map((entry) => entry.action)).toEqual([
        "tenant.installed",
        "config.updated",
        "flag.updated",
        "component.registered",
        "secret.attached",
        "tenant.uninstalled",
      ]);
      expect(history.entries.map((entry) => entry.version)).toEqual([1, 2, 3, 4, 5, 6]);
      expect(history.entries.every((entry) => entry.tenant === key)).toBe(true);
      expect(history.entries.at(0)?.actor).toBe("installer");
      expect(history.entries.at(-1)?.actor).toBe("admin");
      expect(history.entries.at(-1)?.at).toBe(TEST_NOW);

      const serialized = JSON.stringify(history.entries);
      expect(serialized).toContain('["token"]');
      expect(serialized).not.toContain("env");
    }),
  );

  it.effect("installs a fresh record after an uninstall", () =>
    Effect.gen(function* () {
      const store = yield* makeStore();
      const first = yield* store.install({
        platform: "discord",
        kind: "guild",
        externalId,
        config: { brand: "Old" },
      });
      yield* store.uninstall(first.tenant.key);

      const second = yield* store.install({
        platform: "discord",
        kind: "guild",
        externalId,
        config: { brand: "New" },
      });

      expect(second.version).toBe(1);
      expect(second.config["brand"]).toBe("New");
      expect(second.tenant.key).toBe(first.tenant.key);
    }),
  );

  it.effect("fails uninstalling an unknown tenant", () =>
    Effect.gen(function* () {
      const store = yield* makeStore();
      yield* store.install({
        platform: "discord",
        kind: "guild",
        externalId: "known",
      });
      const missingKey = tenantKeyOf({
        platform: "discord",
        kind: "guild",
        externalId: "missing",
      });
      const error = yield* Effect.flip(store.uninstall(missingKey));
      expect(error).toBeInstanceOf(TenantNotFound);
    }),
  );

  it.effect("rejects an install whose kind does not match the platform", () =>
    Effect.gen(function* () {
      const store = yield* makeStore();
      const error = yield* Effect.flip(
        store.install({ platform: "discord", kind: "workspace", externalId: "acme" }),
      );
      expect(error).toBeInstanceOf(TenantNotResolved);
    }),
  );

  it.effect("drops a raw secret value at the schema boundary", () =>
    Effect.gen(function* () {
      const store = yield* makeStore();
      const installed = yield* store.install({
        platform: "slack",
        kind: "workspace",
        externalId: "T123",
      });
      const decoded = yield* Schema.decodeUnknownEffect(SecretRef)({
        provider: "env",
        name: "SLACK_TOKEN",
        value: "super-secret-value",
      });
      yield* store.attachSecret(installed.tenant.key, "token", decoded);

      const stored = yield* store.get(installed.tenant.key);
      expect(Option.isSome(stored)).toBe(true);
      if (Option.isSome(stored)) {
        const serialized = JSON.stringify(stored.value);
        expect(serialized).toContain("SLACK_TOKEN");
        expect(serialized).not.toContain("super-secret-value");
      }
    }),
  );
});
