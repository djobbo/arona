import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit, Option } from "effect";
import { tenantKeyOf } from "../schema";
import { makeStore } from "./support";

const setup = Effect.gen(function* () {
  const store = yield* makeStore({ attempts: 100 });
  const installed = yield* store.install({
    platform: "discord",
    kind: "guild",
    externalId: "acme",
  });
  return { store, key: installed.tenant.key };
});

describe("concurrent updates", () => {
  it.effect("lands every disjoint config write without losing a version", () =>
    Effect.gen(function* () {
      const { store, key } = yield* setup;
      const names = Array.from({ length: 24 }, (_, index) => `config.${index}`);

      yield* Effect.forEach(names, (name) => store.setConfigValue(key, name, name.length), {
        concurrency: "unbounded",
      });

      const record = yield* store.get(key);
      expect(Option.isSome(record)).toBe(true);
      if (Option.isSome(record)) {
        expect(record.value.version).toBe(1 + names.length);
        expect(Object.keys(record.value.config)).toHaveLength(names.length);
        for (const name of names) {
          expect(record.value.config[name]).toBe(name.length);
        }
      }
    }),
  );

  it.effect("serializes concurrent writes to the same flag", () =>
    Effect.gen(function* () {
      const { store, key } = yield* setup;
      const updates = Array.from({ length: 16 }, (_, index) => index);

      yield* Effect.forEach(
        updates,
        (index) => store.setFlag(key, { key: "checkout", enabled: index % 2 === 0 }),
        { concurrency: "unbounded" },
      );

      const record = yield* store.get(key);
      expect(Option.isSome(record)).toBe(true);
      if (Option.isSome(record)) {
        expect(record.value.version).toBe(1 + updates.length);
        expect(typeof record.value.flags["checkout"]?.enabled).toBe("boolean");
      }
    }),
  );

  it.effect("installs one tenant when two installs race", () =>
    Effect.gen(function* () {
      const store = yield* makeStore({ attempts: 100 });
      const attempts = yield* Effect.forEach(
        ["first", "second"],
        () =>
          Effect.exit(
            store.install({
              platform: "discord",
              kind: "guild",
              externalId: "race",
            }),
          ),
        { concurrency: "unbounded" },
      );

      expect(attempts.filter(Exit.isSuccess)).toHaveLength(1);
      expect(attempts.filter(Exit.isFailure)).toHaveLength(1);

      const key = tenantKeyOf({ platform: "discord", kind: "guild", externalId: "race" });
      const record = yield* store.get(key);
      expect(Option.isSome(record)).toBe(true);
      if (Option.isSome(record)) expect(record.value.version).toBe(1);
    }),
  );

  it.effect("leaves no record when an uninstall races an update", () =>
    Effect.gen(function* () {
      const { store, key } = yield* setup;
      yield* Effect.all(
        [
          Effect.exit(store.setConfigValue(key, "brand", "Acme")),
          Effect.exit(store.uninstall(key)),
        ],
        { concurrency: "unbounded" },
      );

      expect(yield* store.get(key)).toEqual(Option.none());
    }),
  );
});
