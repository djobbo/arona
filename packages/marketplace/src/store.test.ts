import { Effect, Option } from "effect";
import { SqlClient } from "effect/sql";
import { SqliteClient } from "@effect/sql-sqlite-node";
import { describe, expect, it } from "@effect/vitest";
import { makeManifest } from "./testing/fixtures";
import { memoryStore, type MarketplaceStoreShape } from "./store";
import { makeSqlStore } from "./store-sql";

const release = (name: string, version: string) => ({
  manifest: makeManifest({ name, version }),
  publishedAt: "2026-01-01T00:00:00.000Z",
});

const lifecycle = (store: MarketplaceStoreShape) =>
  Effect.gen(function* () {
    yield* store.put(release("@arona/counter", "1.0.0"));
    yield* store.put(release("@arona/counter", "1.1.0"));
    yield* store.put(release("@arona/logger", "2.0.0"));

    const found = yield* store.get("@arona/counter", "1.1.0");
    expect(Option.getOrUndefined(found)?.manifest.version).toBe("1.1.0");

    const missing = yield* store.get("@arona/counter", "9.9.9");
    expect(Option.isNone(missing)).toBe(true);

    const versions = yield* store.versions("@arona/counter");
    expect(versions.map((item) => item.manifest.version).sort()).toEqual(["1.0.0", "1.1.0"]);

    const all = yield* store.all;
    expect(all.length).toBe(3);

    expect(yield* store.remove("@arona/logger", "2.0.0")).toBe(true);
    expect(yield* store.remove("@arona/logger", "2.0.0")).toBe(false);
    expect((yield* store.all).length).toBe(2);
  });

describe("memory store", () => {
  it.effect("stores, reads, lists and removes releases", () =>
    Effect.gen(function* () {
      const store = yield* memoryStore;
      yield* lifecycle(store);
    }),
  );

  it.effect("keeps stores isolated", () =>
    Effect.gen(function* () {
      const first = yield* memoryStore;
      const second = yield* memoryStore;
      yield* first.put(release("@arona/counter", "1.0.0"));
      expect((yield* second.all).length).toBe(0);
    }),
  );
});

describe("SQL store", () => {
  it.effect("implements the same contract over Effect SQL", () =>
    Effect.gen(function* () {
      const client = yield* SqlClient.SqlClient;
      const store = yield* makeSqlStore(client);
      yield* lifecycle(store);
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the published version immutable on repeated puts", () =>
    Effect.gen(function* () {
      const client = yield* SqlClient.SqlClient;
      const store = yield* makeSqlStore(client);
      yield* store.put(release("@arona/counter", "1.0.0"));
      yield* store.put(release("@arona/counter", "1.0.0"));
      expect((yield* store.versions("@arona/counter")).length).toBe(1);
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );
});
