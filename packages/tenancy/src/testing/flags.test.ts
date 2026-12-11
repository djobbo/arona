import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { FlagNotFound, type TenancyError } from "../errors";
import { tenantKeyOf } from "../schema";
import type { TenantStoreShape } from "../store";
import { makeStore, TEST_NOW } from "./support";

const key = tenantKeyOf({ platform: "discord", kind: "guild", externalId: "acme" });

const withStore = (run: (store: TenantStoreShape) => Effect.Effect<void, TenancyError>) =>
  Effect.gen(function* () {
    const store = yield* makeStore();
    yield* store.install({ platform: "discord", kind: "guild", externalId: "acme" });
    yield* run(store);
  });

describe("flag evaluation through the store", () => {
  it.effect("evaluates a default-on flag", () =>
    withStore((store) =>
      Effect.gen(function* () {
        const updated = yield* store.setFlag(key, { key: "checkout", enabled: true });
        expect(updated.flags["checkout"]?.updatedAt).toBe(TEST_NOW);

        expect(yield* store.evaluateFlag(key, "checkout", "u1")).toEqual({
          key: "checkout",
          enabled: true,
          reason: "default",
        });
      }),
    ),
  );

  it.effect("evaluates a disabled flag", () =>
    withStore((store) =>
      Effect.gen(function* () {
        yield* store.setFlag(key, { key: "checkout", enabled: false });
        expect(yield* store.evaluateFlag(key, "checkout", "u1")).toEqual({
          key: "checkout",
          enabled: false,
          reason: "disabled",
        });
      }),
    ),
  );

  it.effect("lets an allow entry override a disabled flag", () =>
    withStore((store) =>
      Effect.gen(function* () {
        yield* store.setFlag(key, { key: "checkout", enabled: false, allow: ["u1"] });
        expect(yield* store.evaluateFlag(key, "checkout", "u1")).toEqual({
          key: "checkout",
          enabled: true,
          reason: "allow",
        });
        expect(yield* store.evaluateFlag(key, "checkout", "u2")).toEqual({
          key: "checkout",
          enabled: false,
          reason: "disabled",
        });
      }),
    ),
  );

  it.effect("lets a deny entry win over an allow entry", () =>
    withStore((store) =>
      Effect.gen(function* () {
        yield* store.setFlag(key, {
          key: "checkout",
          enabled: true,
          allow: ["u1"],
          deny: ["u1"],
        });
        expect(yield* store.evaluateFlag(key, "checkout", "u1")).toEqual({
          key: "checkout",
          enabled: false,
          reason: "deny",
        });
      }),
    ),
  );

  it.effect("evaluates a 0 percent rollout as off and a 100 percent rollout as on", () =>
    withStore((store) =>
      Effect.gen(function* () {
        yield* store.setFlag(key, {
          key: "zero",
          enabled: true,
          rollout: { percentage: 0 },
        });
        yield* store.setFlag(key, {
          key: "full",
          enabled: true,
          rollout: { percentage: 100 },
        });

        const zero = yield* store.evaluateFlag(key, "zero", "u1");
        expect(zero.enabled).toBe(false);
        expect(zero.reason).toBe("rollout");
        expect(zero.bucket).toBeGreaterThanOrEqual(0);
        expect(zero.bucket).toBeLessThan(100);

        const full = yield* store.evaluateFlag(key, "full", "u1");
        expect(full.enabled).toBe(true);
        expect(full.reason).toBe("rollout");
      }),
    ),
  );

  it.effect("defaults the subject to the tenant key", () =>
    withStore((store) =>
      Effect.gen(function* () {
        yield* store.setFlag(key, { key: "checkout", enabled: true });
        expect(yield* store.evaluateFlag(key, "checkout")).toEqual(
          yield* store.evaluateFlag(key, "checkout", key),
        );
      }),
    ),
  );

  it.effect("fails with FlagNotFound for an unknown flag", () =>
    withStore((store) =>
      Effect.gen(function* () {
        const failure = yield* store.evaluateFlag(key, "missing").pipe(
          Effect.catchTags({
            FlagNotFound: (error) => Effect.succeed(error),
            TenancyStoreError: (error) => Effect.die(error),
            TenantNotFound: (error) => Effect.die(error),
          }),
        );
        expect(failure).toBeInstanceOf(FlagNotFound);
      }),
    ),
  );

  it.effect("treats removing an absent flag as a no-op without a new version", () =>
    withStore((store) =>
      Effect.gen(function* () {
        const before = yield* store.get(key);
        const after = yield* store.removeFlag(key, "missing");
        expect(Option.isSome(before)).toBe(true);
        if (Option.isSome(before)) expect(after.version).toBe(before.value.version);
      }),
    ),
  );
});
