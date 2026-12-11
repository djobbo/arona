import {
  MessageSessionStore,
  SessionAlreadyExists,
  SessionClosed,
  SessionConflict,
  SessionExpired,
  SessionLeaseLost,
  SessionNotFound,
  type MessageSession,
} from "@arona/core";
import { Cause, Effect, Exit, Option } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { make, layer } from "../index";
import { makeFakeRedis } from "./fake";

interface TestClock {
  now: number;
}

const fixture = (id: string, overrides: Partial<MessageSession> = {}): MessageSession => ({
  id,
  version: 0,
  status: "active",
  component: "Counter",
  build: "test",
  props: { message: "hello" },
  state: { "/Counter": { count: 0 } },
  ephemeral: false,
  createdAt: 1_000,
  updatedAt: 1_000,
  ...overrides,
});

const errorOf = <A, E>(exit: Exit.Exit<A, E>): E | undefined =>
  Exit.isSuccess(exit) ? undefined : Option.getOrUndefined(Cause.findErrorOption(exit.cause));

const testStore = (clock: TestClock, options: { readonly expiryGraceMs?: number } = {}) =>
  Effect.gen(function* () {
    const client = yield* makeFakeRedis({ clock: () => clock.now });
    const store = make(client, { clock: () => clock.now, ...options });
    return { client, store };
  });

describe("@arona/store-redis conformance", () => {
  it.effect("creates, reads, compare-and-swaps, and closes a session", () =>
    Effect.gen(function* () {
      const clock = { now: 1_000 };
      const { store } = yield* testStore(clock);
      expect(store.consistency).toBe("strong");

      yield* store.create(fixture("s1"));
      const created = yield* store.create(fixture("s1")).pipe(Effect.exit);
      expect(errorOf(created)).toBeInstanceOf(SessionAlreadyExists);

      const found = yield* store.get("s1");
      expect(Option.getOrUndefined(found)?.props).toEqual({ message: "hello" });

      const updated = yield* store.update("s1", 0, (current) => ({
        ...current,
        props: { message: "updated" },
      }));
      expect(updated.version).toBe(1);
      expect(updated.props).toEqual({ message: "updated" });

      const stale = yield* store
        .update("s1", 0, (current) => ({ ...current, props: { message: "stale" } }))
        .pipe(Effect.exit);
      expect(errorOf(stale)).toBeInstanceOf(SessionConflict);

      yield* store.close("s1");
      expect(Option.getOrUndefined(yield* store.get("s1"))?.status).toBe("closed");
      yield* store.close("s1");

      const missing = yield* store.close("missing").pipe(Effect.exit);
      expect(errorOf(missing)).toBeInstanceOf(SessionNotFound);
    }),
  );

  it.effect("moves pending to active with setState and keeps the version", () =>
    Effect.gen(function* () {
      const clock = { now: 1_000 };
      const { store } = yield* testStore(clock);
      yield* store.create(fixture("state", { status: "pending", state: undefined }));

      const active = yield* store.setState("state", 0, { "/Counter": { count: 2 } });
      expect(active.status).toBe("active");
      expect(active.version).toBe(0);
      expect(active.state).toEqual({ "/Counter": { count: 2 } });
    }),
  );

  it.effect("enforces writer-lease mutual exclusion in the same script as the version", () =>
    Effect.gen(function* () {
      const clock = { now: 1_000 };
      const { store } = yield* testStore(clock);
      yield* store.create(fixture("lease"));

      expect(yield* store.acquire("lease", "alice", 1_000)).toBe(true);
      expect(yield* store.acquire("lease", "bob", 1_000)).toBe(false);
      expect(yield* store.renew("lease", "alice", 1_000)).toBe(true);
      expect(yield* store.renew("lease", "bob", 1_000)).toBe(false);

      const owned = yield* store.update(
        "lease",
        0,
        (current) => ({ ...current, props: { n: 1 } }),
        "alice",
      );
      expect(owned.version).toBe(1);

      const stolen = yield* store
        .update("lease", 1, (current) => ({ ...current, props: { n: 2 } }), "bob")
        .pipe(Effect.exit);
      expect(errorOf(stolen)).toBeInstanceOf(SessionLeaseLost);

      yield* store.release("lease", "alice");
      expect(yield* store.acquire("lease", "bob", 1_000)).toBe(true);
      yield* store.release("lease", "bob");

      clock.now = 1_500;
      expect(yield* store.acquire("lease", "carol", 10)).toBe(true);
      clock.now = 1_511;
      const expiredLease = yield* store
        .update("lease", 1, (current) => current, "carol")
        .pipe(Effect.exit);
      expect(errorOf(expiredLease)).toBeInstanceOf(SessionLeaseLost);
    }),
  );

  it.effect("fails mutations after expiry, hides expired sessions, and sweeps them", () =>
    Effect.gen(function* () {
      const clock = { now: 1_000 };
      const { store } = yield* testStore(clock);
      yield* store.create(fixture("short", { expiresAt: 1_050 }));
      clock.now = 1_051;

      const blocked = yield* store.update("short", 0, (current) => current).pipe(Effect.exit);
      expect(errorOf(blocked)).toBeInstanceOf(SessionExpired);

      const acquire = yield* store.acquire("short", "alice", 100).pipe(Effect.exit);
      expect(errorOf(acquire)).toBeInstanceOf(SessionExpired);

      expect((yield* store.listActive({ limit: 10 })).sessions).toEqual([]);
      expect((yield* store.sweep(1_051, { limit: 10 })).removed).toBe(1);
      expect(Option.isNone(yield* store.get("short"))).toBe(true);
    }),
  );

  it.effect("evicts the session, message, and lease keys through their Redis TTLs", () =>
    Effect.gen(function* () {
      const clock = { now: 1_000 };
      const { client, store } = yield* testStore(clock, { expiryGraceMs: 0 });
      yield* store.create(fixture("ttl", { expiresAt: 1_050 }));
      yield* store.attachMessage("ttl", { id: "m-ttl" });
      expect(yield* store.acquire("ttl", "alice", 40)).toBe(true);

      clock.now = 1_051;
      expect(Option.isNone(yield* store.get("ttl"))).toBe(true);
      expect(Option.isNone(yield* client.get("arona:session:ttl"))).toBe(true);
      expect(Option.isNone(yield* client.get("arona:message:m-ttl"))).toBe(true);
      expect(Option.isNone(yield* client.get("arona:lease:ttl"))).toBe(true);
    }),
  );

  it.effect("closes an expired session so a late interaction sees closed, not expired", () =>
    Effect.gen(function* () {
      const clock = { now: 1_000 };
      const { store } = yield* testStore(clock);
      yield* store.create(fixture("late-close", { expiresAt: 1_050 }));

      clock.now = 1_051;
      yield* store.close("late-close");
      expect(Option.getOrUndefined(yield* store.get("late-close"))?.status).toBe("closed");

      const blocked = yield* store.update("late-close", 1, (current) => current).pipe(Effect.exit);
      expect(errorOf(blocked)).toBeInstanceOf(SessionClosed);
    }),
  );

  it.effect("attaches a message, reindexes it, and clears it on sweep", () =>
    Effect.gen(function* () {
      const clock = { now: 1_000 };
      const { store } = yield* testStore(clock);
      yield* store.create(fixture("message"));

      const first = yield* store.attachMessage("message", { id: "m1", channelId: "c1" });
      expect(first.message?.id).toBe("m1");
      expect(first.version).toBe(0);
      expect(Option.getOrUndefined(yield* store.findByMessage("m1"))).toBe("message");

      const second = yield* store.attachMessage("message", { id: "m2" });
      expect(second.message?.id).toBe("m2");
      expect(Option.isNone(yield* store.findByMessage("m1"))).toBe(true);
      expect(Option.getOrUndefined(yield* store.findByMessage("m2"))).toBe("message");

      yield* store.close("message");
      expect((yield* store.sweep(1_000, { limit: 10 })).removed).toBe(1);
      expect(Option.isNone(yield* store.findByMessage("m2"))).toBe(true);
    }),
  );

  it.effect("pages active sessions by id and sweeps in bounded batches", () =>
    Effect.gen(function* () {
      const clock = { now: 1_000 };
      const { store } = yield* testStore(clock);
      for (const id of ["a", "b", "c", "d", "e"]) yield* store.create(fixture(id));

      const first = yield* store.listActive({ limit: 2 });
      expect(first.sessions.map((entry) => entry.id)).toEqual(["a", "b"]);
      expect(first.cursor).toBeDefined();

      const second = yield* store.listActive({ limit: 2, cursor: first.cursor });
      expect(second.sessions.map((entry) => entry.id)).toEqual(["c", "d"]);

      const third = yield* store.listActive({ limit: 2, cursor: second.cursor });
      expect(third.sessions.map((entry) => entry.id)).toEqual(["e"]);
      expect(third.cursor).toBeUndefined();

      for (const id of ["a", "b", "c"]) yield* store.close(id);

      let cursor: string | undefined;
      let removed = 0;
      do {
        const page = yield* store.sweep(1_000, {
          limit: 2,
          ...(cursor === undefined ? {} : { cursor }),
        });
        removed += page.removed;
        cursor = page.cursor;
      } while (cursor !== undefined);

      expect(removed).toBe(3);
      expect((yield* store.listActive({ limit: 10 })).sessions.map((entry) => entry.id)).toEqual([
        "d",
        "e",
      ]);
    }),
  );

  it.effect("serializes concurrent writers on one version", () =>
    Effect.gen(function* () {
      const clock = { now: 1_000 };
      const { store } = yield* testStore(clock);
      yield* store.create(fixture("race"));

      const exits = yield* Effect.forEach(
        [0, 1, 2, 3, 4, 5, 6, 7],
        (writer) =>
          Effect.exit(store.update("race", 0, (current) => ({ ...current, props: { writer } }))),
        { concurrency: "unbounded" },
      );

      const successes = exits.filter(Exit.isSuccess);
      expect(successes.length).toBe(1);
      for (const exit of exits) {
        if (!Exit.isSuccess(exit)) expect(errorOf(exit)).toBeInstanceOf(SessionConflict);
      }

      const stored = Option.getOrUndefined(yield* store.get("race"));
      expect(stored?.version).toBe(1);
      expect(typeof stored?.props).toBe("object");
    }),
  );

  it.effect("uses a configured key prefix, including a cluster hash tag", () =>
    Effect.gen(function* () {
      const clock = { now: 1_000 };
      const client = yield* makeFakeRedis({ clock: () => clock.now });
      const store = make(client, { clock: () => clock.now, keyPrefix: "{arona}:" });
      yield* store.create(fixture("prefixed"));

      expect(Option.isSome(yield* client.get("{arona}:session:prefixed"))).toBe(true);
      expect(Option.getOrUndefined(yield* store.get("prefixed"))?.id).toBe("prefixed");
    }),
  );

  it.effect("provides the store through a layer", () =>
    Effect.gen(function* () {
      const client = yield* makeFakeRedis();
      yield* Effect.gen(function* () {
        const store = yield* MessageSessionStore;
        yield* store.create(fixture("layered"));
        expect(Option.getOrUndefined(yield* store.get("layered"))?.id).toBe("layered");
      }).pipe(Effect.provide(layer(client)));
    }),
  );

  it.effect("reports closed sessions before expired ones", () =>
    Effect.gen(function* () {
      const clock = { now: 1_000 };
      const { store } = yield* testStore(clock);
      yield* store.create(fixture("both", { expiresAt: 1_050 }));
      yield* store.close("both");
      clock.now = 1_051;

      const closed = yield* store.update("both", 1, (current) => current).pipe(Effect.exit);
      expect(errorOf(closed)).toBeInstanceOf(SessionClosed);
    }),
  );
});
