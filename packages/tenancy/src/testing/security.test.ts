import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit, Option } from "effect";
import { makeTenantScope } from "../scope";
import { tenantKeyOf, type SecretRef, type TenantRecord } from "../schema";
import { makeStore } from "./support";

const key = tenantKeyOf({ platform: "discord", kind: "guild", externalId: "acme" });

const emptyRecord = (): TenantRecord => ({
  tenant: {
    key,
    platform: "discord",
    kind: "guild",
    externalId: "acme",
    installedAt: 1,
  },
  version: 1,
  config: {},
  flags: {},
  components: {},
  secrets: {},
  updatedAt: 1,
});

describe("tenant scope prototype safety", () => {
  it.effect("does not resolve Object.prototype names as tenant entries", () =>
    Effect.gen(function* () {
      const scope = makeTenantScope(emptyRecord(), "u1");
      expect(Option.isNone(scope.configValue("toString"))).toBe(true);
      expect(Option.isNone(scope.configString("constructor"))).toBe(true);
      expect(Option.isNone(scope.flag("constructor"))).toBe(true);
      expect(Option.isNone(scope.component("toString"))).toBe(true);
      expect(Option.isNone(scope.secret("__proto__"))).toBe(true);
      expect(Exit.isFailure(yield* Effect.exit(scope.requireComponent("toString")))).toBe(true);
    }),
  );
});

describe("tenant store input validation", () => {
  it.effect("strips a raw secret value and rejects reserved keys", () =>
    Effect.gen(function* () {
      const store = yield* makeStore();
      const raw = {
        provider: "env",
        name: "TOKEN",
        value: "hunter2",
      } as unknown as SecretRef;
      const installed = yield* store.install({
        platform: "discord",
        kind: "guild",
        externalId: "acme",
        secrets: { token: raw },
      });
      expect((installed.secrets["token"] as { value?: string }).value).toBeUndefined();
      expect(installed.secrets["token"]?.name).toBe("TOKEN");

      const reserved = yield* Effect.exit(store.setConfigValue(key, "__proto__", "polluted"));
      expect(Exit.isFailure(reserved)).toBe(true);
      expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
    }),
  );

  it.effect("rejects an invalid config value and rollout percentage", () =>
    Effect.gen(function* () {
      const store = yield* makeStore();
      yield* store.install({ platform: "discord", kind: "guild", externalId: "acme" });

      const nested = yield* Effect.exit(store.setConfigValue(key, "nested", { a: 1 } as never));
      expect(Exit.isFailure(nested)).toBe(true);

      const rollout = yield* Effect.exit(
        store.setFlag(key, {
          key: "checkout",
          enabled: true,
          rollout: { percentage: 250 },
        } as never),
      );
      expect(Exit.isFailure(rollout)).toBe(true);
    }),
  );
});
