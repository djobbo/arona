import { Effect, Layer } from "effect";
import { Digest } from "effect/crypto";
import { describe, expect, it } from "@effect/vitest";
import * as Audit from "./audit.ts";

const platform = Layer.merge(Audit.layerWebCrypto, Digest.layerWebCrypto);

const actor = (id: string): Audit.AuditActor =>
  new Audit.AuditActor({ id, kind: "user", displayName: id });

const event = (sequence: number, action = "audit.read", actorId = "alice"): Audit.AuditEvent =>
  new Audit.AuditEvent({
    actor: actor(actorId),
    action,
    resource: "tenant/acme/audit",
    outcome: "allow",
    details: { sequence },
    id: `event-${sequence}`,
    occurredAt: 1_700_000_000_000 + sequence,
  });

const tampered = (record: Audit.AuditRecord): Audit.AuditRecord =>
  new Audit.AuditRecord({
    sequence: record.sequence,
    id: record.id,
    recordedAt: record.recordedAt,
    actor: record.actor,
    action: `${record.action}.tampered`,
    resource: record.resource,
    outcome: record.outcome,
    details: record.details,
    redactedPaths: [...record.redactedPaths],
    previousHash: record.previousHash,
    hash: record.hash,
  });

describe("audit log", () => {
  it.effect("appends immutable records with a linked hash chain", () =>
    Effect.gen(function* () {
      const log = yield* Audit.AuditLog;
      const first = yield* log.append(event(1));
      const second = yield* log.append(event(2));
      const third = yield* log.append(event(3));

      expect(first.sequence).toBe(1);
      expect(first.previousHash).toBe(Audit.GENESIS_HASH);
      expect(second.previousHash).toBe(first.hash);
      expect(third.previousHash).toBe(second.hash);
      expect(first.hash).toHaveLength(64);
      expect(new Set([first.hash, second.hash, third.hash]).size).toBe(3);
      expect(Object.isFrozen(first)).toBe(true);

      const verification = yield* log.verify;
      expect(verification.valid).toBe(true);
      expect(verification.checked).toBe(3);
      expect(verification.failedAt).toBeUndefined();
    }).pipe(Effect.provide(platform)),
  );

  it.effect("copies and freezes nested details", () =>
    Effect.gen(function* () {
      const log = yield* Audit.AuditLog;
      const source = { email: "alice@example.com", nested: { token: "secret" } };
      const record = yield* log.append(
        new Audit.AuditEvent({
          actor: actor("alice"),
          action: "audit.read",
          resource: "tenant/acme/audit",
          outcome: "allow",
          details: source,
          id: "frozen-event",
          occurredAt: 1_700_000_000_000,
        }),
      );

      expect(Object.isFrozen(record.details)).toBe(true);
      expect(Object.isFrozen(record.actor)).toBe(true);
      expect(Object.isFrozen(record.redactedPaths)).toBe(true);
      source.email = "mallory@example.com";
      source.nested.token = "changed";
      expect(JSON.stringify(record.details)).toContain("alice@example.com");
      expect(JSON.stringify(record.details)).toContain("secret");
      expect((yield* log.verify).valid).toBe(true);
    }).pipe(Effect.provide(platform)),
  );

  it.effect("serializes concurrent appends into one valid chain", () =>
    Effect.gen(function* () {
      const log = yield* Audit.AuditLog;
      const appended = yield* Effect.forEach(
        Array.from({ length: 25 }, (_, index) => index + 1),
        (index) => log.append(event(index)),
        { concurrency: "unbounded" },
      );

      expect(appended.map((record) => record.sequence).sort((left, right) => left - right)).toEqual(
        Array.from({ length: 25 }, (_, index) => index + 1),
      );
      expect((yield* log.verify).valid).toBe(true);
    }).pipe(Effect.provide(platform)),
  );

  it.effect("rejects a record whose contents were edited", () =>
    Effect.gen(function* () {
      const log = yield* Audit.AuditLog;
      yield* log.append(event(1));
      yield* log.append(event(2));
      yield* log.append(event(3));

      const records = yield* log.snapshot;
      const altered = records.map((record) => (record.sequence === 2 ? tampered(record) : record));
      const verification = yield* Audit.verifyChain(altered);
      expect(verification.valid).toBe(false);
      expect(verification.failedAt).toBe(2);
      expect(verification.reason).toBe("Record hash does not match its contents.");
    }).pipe(Effect.provide(platform)),
  );

  it.effect("detects a removed record as a sequence gap", () =>
    Effect.gen(function* () {
      const log = yield* Audit.AuditLog;
      yield* log.append(event(1));
      yield* log.append(event(2));
      yield* log.append(event(3));

      const records = yield* log.snapshot;
      const missing = records.filter((record) => record.sequence !== 2);
      const verification = yield* Audit.verifyChain(missing);
      expect(verification.valid).toBe(false);
      expect(verification.failedAt).toBe(3);
      expect(verification.reason).toBe("Expected sequence 2.");
    }).pipe(Effect.provide(platform)),
  );

  it.effect("queries with stable forward pagination and filters", () =>
    Effect.gen(function* () {
      const log = yield* Audit.AuditLog;
      yield* log.append(event(1));
      yield* log.append(event(2, "audit.read", "bob"));
      yield* log.append(event(3));
      yield* log.append(event(4, "audit.export", "bob"));
      yield* log.append(event(5));

      const first = yield* log.query({ limit: 2 });
      expect(first.records.map((record) => record.sequence)).toEqual([1, 2]);
      expect(first.hasMore).toBe(true);
      expect(first.nextCursor).toBe("2");

      const cursor = first.nextCursor;
      if (cursor === undefined) return yield* Effect.die("missing cursor");
      const second = yield* log.query({ limit: 2, cursor });
      expect(second.records.map((record) => record.sequence)).toEqual([3, 4]);

      const bob = yield* log.query({ actorId: "bob" });
      expect(bob.records.map((record) => record.sequence)).toEqual([2, 4]);
      expect(bob.hasMore).toBe(false);
      expect(bob.nextCursor).toBeUndefined();

      const exported = yield* log.query({ action: "audit.export" });
      expect(exported.records.map((record) => record.sequence)).toEqual([4]);
    }).pipe(Effect.provide(platform)),
  );

  it.effect("rejects an invalid cursor and clamps page size", () =>
    Effect.gen(function* () {
      const log = yield* Audit.AuditLog;
      yield* log.append(event(1));
      const error = yield* log.query({ cursor: "not-a-sequence" }).pipe(Effect.flip);
      expect(error.code).toBe("invalid_cursor");

      const page = yield* log.query({ limit: 10_000 });
      expect(page.records).toHaveLength(1);
    }).pipe(Effect.provide(platform)),
  );

  it.effect("exports JSON and NDJSON with verification hashes", () =>
    Effect.gen(function* () {
      const log = yield* Audit.AuditLog;
      yield* log.append(event(1));
      yield* log.append(event(2));

      const json = yield* log.exportLog("json");
      const parsed = JSON.parse(json);
      expect(Array.isArray(parsed)).toBe(true);
      expect(json).toContain('"hash"');
      expect(json).toContain('"previousHash"');

      const ndjson = yield* log.exportLog("ndjson");
      const lines = ndjson.trim().split("\n");
      expect(lines).toHaveLength(2);
      expect(lines.every((line) => line.includes('"hash"'))).toBe(true);
    }).pipe(Effect.provide(platform)),
  );
});
