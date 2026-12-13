import { Effect, Layer, Option } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { SqliteClient } from "@effect/sql-sqlite-node";
import { GrantConflict } from "./errors";
import type { GrantInput, TrialInput } from "./schema";
import { EntitlementStore, type EntitlementStoreShape } from "./store";
import { MemoryStore } from "./store-memory";
import { SqlStore } from "./store-sql";

const now = 1_000_000;

const grantInput = (
  overrides: {
    readonly subject?: string;
    readonly key?: string;
    readonly feature?: string;
    readonly expiresAt?: number;
  } = {},
): GrantInput => ({
  subject: overrides.subject ?? "user-1",
  idempotencyKey: overrides.key ?? "sub-1",
  planId: "pro",
  entitlements: [{ feature: overrides.feature ?? "priority-support" }],
  source: "provider",
  grantedAt: now,
  ...(overrides.expiresAt === undefined ? {} : { expiresAt: overrides.expiresAt }),
});

const trialInput = (): TrialInput => ({
  subject: "user-1",
  planId: "pro",
  entitlements: [{ feature: "long-memory" }],
  startedAt: now,
  expiresAt: now + 7 * 86_400_000,
});

const exerciseStore = (store: EntitlementStoreShape) =>
  Effect.gen(function* () {
    const first = yield* store.grant(grantInput());
    const replay = yield* store.grant(grantInput());
    expect(replay.id).toBe(first.id);
    expect(yield* store.grantsFor("user-1")).toHaveLength(1);

    const renewed = yield* store.grant(grantInput({ expiresAt: now + 500, feature: "premium" }));
    expect(renewed.id).toBe(first.id);
    expect(renewed.expiresAt).toBe(now + 500);
    expect(renewed.entitlements).toEqual([{ feature: "premium" }]);

    const concurrent = yield* Effect.forEach(
      Array.from({ length: 20 }, () => store.grant(grantInput({ key: "sub-concurrent" }))),
      (effect) => effect,
      { concurrency: "unbounded" },
    );
    expect(new Set(concurrent.map((grant) => grant.id)).size).toBe(1);
    expect((yield* store.grantsFor("user-1")).length).toBe(2);

    const revoked = yield* store.revokeByKey({
      subject: "user-1",
      idempotencyKey: "sub-1",
      revokedAt: now + 10,
    });
    expect(Option.getOrThrow(revoked).status).toBe("revoked");
    const revokedAgain = yield* store.revokeByKey({
      subject: "user-1",
      idempotencyKey: "sub-1",
      revokedAt: now + 20,
    });
    expect(Option.getOrThrow(revokedAgain).revokedAt).toBe(now + 10);

    yield* store.grant(
      grantInput({
        key: "sub-expiring",
        feature: "expiring-feature",
        expiresAt: now + 100,
      }),
    );
    const before = yield* store.entitlementsFor("user-1", now + 50);
    expect(before.map((entitlement) => entitlement.feature)).toContain("expiring-feature");
    const after = yield* store.entitlementsFor("user-1", now + 200);
    expect(after.map((entitlement) => entitlement.feature)).not.toContain("expiring-feature");

    const swept = yield* store.sweepExpired(now + 200);
    expect(swept.grants).toBe(1);
    const sweptAgain = yield* store.sweepExpired(now + 200);
    expect(sweptAgain.grants).toBe(0);
    const expired = yield* store.grantsFor("user-1");
    expect(expired.find((grant) => grant.idempotencyKey === "sub-expiring")?.status).toBe(
      "expired",
    );

    const trial = yield* store.startTrial(trialInput());
    const trialReplay = yield* store.startTrial(trialInput());
    expect(trialReplay.id).toBe(trial.id);
    expect((yield* store.grantsFor("user-1")).length).toBe(3);
    expect(
      (yield* store.entitlementsFor("user-1", now + 1000)).map((entitlement) => entitlement.source),
    ).toContain("trial");

    yield* store.endTrial({ subject: "user-1", planId: "pro", endedAt: now + 2000 });
    expect(
      (yield* store.entitlementsFor("user-1", now + 3000)).some(
        (entitlement) => entitlement.feature === "long-memory",
      ),
    ).toBe(false);

    expect(yield* store.recordEvent("evt-1", now)).toBe(true);
    expect(yield* store.recordEvent("evt-1", now)).toBe(false);
  });

describe("entitlement store", () => {
  it.effect("is idempotent for grants, revokes, trials, and events (memory)", () =>
    Effect.gen(function* () {
      const store = yield* MemoryStore.make;
      yield* exerciseStore(store);
    }),
  );

  it.effect("agrees on the same behaviour through the SQL adapter", () =>
    Effect.gen(function* () {
      const store = yield* EntitlementStore;
      yield* exerciseStore(store);
    }).pipe(
      Effect.provide(
        SqlStore.layer().pipe(
          Layer.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true })),
        ),
      ),
    ),
  );

  it.effect("returns a typed conflict when a key changes subject", () =>
    Effect.gen(function* () {
      const store = yield* MemoryStore.make;
      yield* store.grant(grantInput());
      const error = yield* store.grant(grantInput({ subject: "user-2" })).pipe(Effect.flip);
      expect(error).toBeInstanceOf(GrantConflict);
      if (error instanceof GrantConflict) {
        expect(error.existingSubject).toBe("user-1");
      }
    }),
  );
});
