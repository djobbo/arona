import { Cause, Clock, Effect, Exit, FileSystem, Option } from "effect";
import { NodeFileSystem } from "@effect/platform-node";
import { withLease, withLeaseWithin, withSessionLease } from "./lease";
import { describe, expect, it } from "@effect/vitest";
import { FileStore } from "./node";
import {
  MessageSessionStore,
  SessionConflict,
  SessionErrorCode,
  SessionLeaseLost,
  SessionRepair,
  SessionStoreError,
  SessionStoreInconsistent,
  asStrongStore,
  type MessageSession,
  type MessageSessionStoreShape,
  type StrongMessageSessionStore,
  encodeInteractionId,
  MemoryStore,
  makeSessionId,
  parseInteractionId,
} from "./index";

const makeTempDirectory = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.makeTempDirectory({ prefix });
  }).pipe(Effect.provide(NodeFileSystem.layer));

const removeDirectory = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.remove(directory, { recursive: true, force: true });
  }).pipe(Effect.provide(NodeFileSystem.layer));

const session = (id: string): MessageSession => ({
  id,
  version: 0,
  status: "active",
  component: "Counter",
  build: "test",
  props: { message: "hello" },
  state: undefined,
  ephemeral: false,
  createdAt: 1,
  updatedAt: 1,
});

const exercise = (store: MessageSessionStoreShape) =>
  Effect.gen(function* () {
    const id = makeSessionId();
    yield* store.create(session(id));

    const found = yield* store.get(id);
    expect(Option.isSome(found)).toBe(true);

    const updated = yield* store.update(id, 0, (current) => ({
      ...current,
      status: "active",
      props: { message: "updated" },
    }));
    expect(updated.version).toBe(1);
    expect(updated.props).toEqual({ message: "updated" });

    const conflict = yield* Effect.exit(
      store.update(id, 0, (current) => ({ ...current, props: { message: "stale" } })),
    );
    expect(Exit.isFailure(conflict)).toBe(true);
    if (Exit.isFailure(conflict)) {
      expect(Option.getOrUndefined(Cause.findErrorOption(conflict.cause))).toBeInstanceOf(
        SessionConflict,
      );
    }

    const withState = yield* store.setState(id, 1, { "/Counter": { count: 1 } });
    expect(withState.version).toBe(1);
    expect(withState.state).toEqual({ "/Counter": { count: 1 } });

    const attached = yield* store.attachMessage(id, {
      id: "message-1",
      channelId: "channel-1",
    });
    expect(attached.version).toBe(1);
    expect(attached.message?.id).toBe("message-1");

    const byMessage = yield* store.findByMessage("message-1");
    expect(Option.getOrUndefined(byMessage)).toBe(id);

    const active = yield* store.listActive();
    expect(active.sessions.map((entry) => entry.id)).toEqual([id]);

    expect(yield* store.acquire(id, "owner-a", 1_000)).toBe(true);
    expect(yield* store.renew(id, "owner-a", 1_000)).toBe(true);
    expect(yield* store.renew(id, "owner-b", 1_000)).toBe(false);
    expect(yield* store.acquire(id, "owner-b", 1_000)).toBe(false);
    yield* store.release(id, "owner-a");
    expect(yield* store.acquire(id, "owner-b", 1_000)).toBe(true);
    yield* store.release(id, "owner-b");

    yield* store.close(id);
    const closed = yield* store.get(id);
    expect(Option.getOrUndefined(closed)?.status).toBe("closed");

    const removed = yield* store.sweep(Date.now());
    expect(removed.removed).toBe(1);
    const gone = yield* store.get(id);
    expect(Option.isNone(gone)).toBe(true);
  });

const inMemory = <A, E>(program: Effect.Effect<A, E, MessageSessionStore>) =>
  program.pipe(Effect.provide(MemoryStore.layer()));

const inFile = <A, E>(directory: string, program: Effect.Effect<A, E, MessageSessionStore>) =>
  program.pipe(Effect.provide(FileStore.layerNode(directory)));

const pagination = Effect.gen(function* () {
  const store = yield* MessageSessionStore;
  for (const id of ["a", "b", "c", "d", "e"]) yield* store.create(session(id));

  const first = yield* store.listActive({ limit: 2 });
  expect(first.sessions.map((entry) => entry.id)).toEqual(["a", "b"]);
  expect(first.cursor).toBe("b");

  const second = yield* store.listActive({ limit: 2, cursor: first.cursor });
  expect(second.sessions.map((entry) => entry.id)).toEqual(["c", "d"]);
  expect(second.cursor).toBe("d");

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
});

describe("MessageSessionStore", () => {
  it.live("pages active sessions and sweeps in bounded batches", () =>
    Effect.gen(function* () {
      yield* inMemory(pagination);

      const directory = yield* makeTempDirectory("arona-sessions-");
      yield* Effect.ensuring(
        inFile(directory, pagination),
        removeDirectory(directory).pipe(Effect.orDie),
      );
    }),
  );

  it.live("pages mixed-case file ids without skipping", () =>
    Effect.gen(function* () {
      const directory = yield* makeTempDirectory("arona-sessions-");
      yield* Effect.ensuring(
        Effect.gen(function* () {
          const store = yield* MessageSessionStore;
          for (const id of ["a", "B"]) yield* store.create(session(id));

          const first = yield* store.listActive({ limit: 1 });
          expect(first.sessions.map((entry) => entry.id)).toEqual(["B"]);

          const second = yield* store.listActive({ limit: 1, cursor: first.cursor });
          expect(second.sessions.map((entry) => entry.id)).toEqual(["a"]);

          const third = yield* store.listActive({ limit: 1, cursor: second.cursor });
          expect(third.sessions).toEqual([]);
        }).pipe(Effect.provide(FileStore.layerNode(directory))),
        removeDirectory(directory).pipe(Effect.orDie),
      );
    }),
  );

  it.live("keeps paged ids sorted after writes invalidate the cache", () =>
    Effect.gen(function* () {
      const store = yield* MemoryStore.make(() => 5_000);
      for (const id of ["b", "d", "f"]) yield* store.create(session(id));

      const first = yield* store.listActive({ limit: 2 });
      expect(first.sessions.map((entry) => entry.id)).toEqual(["b", "d"]);
      expect(first.cursor).toBe("d");

      // Insert before the cursor after the id list was cached.
      yield* store.create(session("a"));
      yield* store.create(session("c"));

      const second = yield* store.listActive({ limit: 2, cursor: first.cursor });
      expect(second.sessions.map((entry) => entry.id)).toEqual(["f"]);

      yield* store.close("d");
      yield* store.close("f");
      const swept = yield* store.sweep(10_000, { limit: 10 });
      expect(swept.removed).toBe(2);
      expect((yield* store.listActive({ limit: 10 })).sessions.map((entry) => entry.id)).toEqual([
        "a",
        "b",
        "c",
      ]);
    }),
  );

  it.effect("rejects a write when the caller does not hold the lease", () =>
    Effect.gen(function* () {
      const store = yield* MemoryStore.make(() => 5_000);
      const id = makeSessionId();
      yield* store.create(session(id));
      expect(yield* store.acquire(id, "owner-a", 1_000)).toBe(true);

      const lost = yield* Effect.exit(store.update(id, 0, (current) => current, "owner-b"));
      expect(Exit.isFailure(lost)).toBe(true);
      if (Exit.isFailure(lost)) {
        expect(Option.getOrUndefined(Cause.findErrorOption(lost.cause))).toBeInstanceOf(
          SessionLeaseLost,
        );
      }

      const kept = yield* store.update(id, 0, (current) => current, "owner-a");
      expect(kept.version).toBe(1);
      const found = yield* store.get(id);
      expect(Option.getOrUndefined(found)?.version).toBe(1);
    }),
  );

  it.live("reports a foreign lease before a stale version in the file store", () =>
    Effect.gen(function* () {
      const directory = yield* makeTempDirectory("arona-sessions-");
      yield* Effect.ensuring(
        inFile(
          directory,
          Effect.gen(function* () {
            const store = yield* MessageSessionStore;
            const id = "lease-order";
            yield* store.create(session(id));
            expect(yield* store.acquire(id, "owner-a", 1_000)).toBe(true);

            const lost = yield* Effect.exit(store.update(id, 99, (current) => current, "owner-b"));
            expect(Exit.isFailure(lost)).toBe(true);
            if (Exit.isFailure(lost)) {
              expect(Option.getOrUndefined(Cause.findErrorOption(lost.cause))).toBeInstanceOf(
                SessionLeaseLost,
              );
            }
          }),
        ),
        removeDirectory(directory).pipe(Effect.orDie),
      );
    }),
  );

  it.effect("observes a lost renewal before the leased body finishes", () =>
    Effect.gen(function* () {
      const store = yield* MemoryStore.make(() => 5_000);
      const id = makeSessionId();
      yield* store.create(session(id));
      const claimed = yield* withSessionLease({
        store: {
          ...store,
          renew: () => Effect.succeed(false),
        },
        sessionId: id,
        leaseTtlMs: 1_000,
        use: (lease) =>
          Effect.gen(function* () {
            yield* Effect.yieldNow;
            return yield* lease.lost;
          }),
      });
      expect(Option.isSome(claimed) && claimed.value).toBe(true);
    }),
  );

  it.live("keeps renewing after one transient store failure", () =>
    Effect.gen(function* () {
      const store = yield* MemoryStore.make(() => 5_000);
      const id = makeSessionId();
      yield* store.create(session(id));
      let renewals = 0;

      const claimed = yield* withSessionLease({
        store: {
          ...store,
          renew: (sessionId, owner, ttlMs) => {
            renewals += 1;
            return renewals === 1
              ? Effect.fail(new SessionStoreError({ message: "transient store failure" }))
              : store.renew(sessionId, owner, ttlMs);
          },
        },
        sessionId: id,
        leaseTtlMs: 200,
        use: (lease) =>
          Effect.gen(function* () {
            yield* Effect.sleep("250 millis");
            return yield* lease.lost;
          }),
      });

      expect(Option.isSome(claimed) && claimed.value).toBe(false);
      expect(renewals).toBeGreaterThanOrEqual(2);
    }),
  );

  it.live("reports a lease lost when renewals keep failing past its TTL", () =>
    Effect.gen(function* () {
      const store = yield* MemoryStore.make(() => 5_000);
      const id = makeSessionId();
      yield* store.create(session(id));

      const claimed = yield* withSessionLease({
        store: {
          ...store,
          renew: () => Effect.fail(new SessionStoreError({ message: "store is down" })),
        },
        sessionId: id,
        leaseTtlMs: 100,
        use: (lease) =>
          Effect.gen(function* () {
            yield* Effect.sleep("250 millis");
            return yield* lease.lost;
          }),
      });

      expect(Option.isSome(claimed) && claimed.value).toBe(true);
    }),
  );

  it.effect("reads the lease store from context", () =>
    Effect.gen(function* () {
      const store = yield* MessageSessionStore;
      const id = makeSessionId();
      yield* store.create(session(id));
      const claimed = yield* withLease({
        sessionId: id,
        leaseTtlMs: 1_000,
        use: () => Effect.succeed("leased"),
      });
      expect(Option.getOrUndefined(claimed)).toBe("leased");
    }).pipe(Effect.provide(MemoryStore.layer())),
  );

  it.effect("supports the lifecycle in memory", () =>
    inMemory(
      Effect.gen(function* () {
        yield* exercise(yield* MessageSessionStore);
      }),
    ),
  );

  it.live("supports the lifecycle in a file", () =>
    Effect.gen(function* () {
      const directory = yield* makeTempDirectory("arona-sessions-");
      yield* Effect.ensuring(
        inFile(
          directory,
          Effect.gen(function* () {
            yield* exercise(yield* MessageSessionStore);
          }),
        ),
        removeDirectory(directory).pipe(Effect.orDie),
      );
    }),
  );

  it.effect("rejects a stale update", () =>
    inMemory(
      Effect.gen(function* () {
        const store = yield* MessageSessionStore;
        const id = makeSessionId();
        yield* store.create(session(id));
        yield* store.update(id, 0, (current) => current);
        const result = yield* Effect.exit(store.update(id, 0, (current) => current));
        expect(Exit.isFailure(result)).toBe(true);
        if (Exit.isFailure(result)) {
          const error = Option.getOrUndefined(Cause.findErrorOption(result.cause));
          expect(error).toBeInstanceOf(SessionConflict);
          if (error instanceof SessionConflict) {
            expect(error.expected).toBe(0);
            expect(error.actual).toBe(1);
          }
        }
      }),
    ),
  );
});

describe("buffered interaction leasing", () => {
  const busyStore = (
    store: StrongMessageSessionStore,
    busyFor: number,
  ): { readonly store: StrongMessageSessionStore; readonly attempts: () => number } => {
    let attempts = 0;
    return {
      store: {
        ...store,
        acquire: (id, owner, ttlMs) =>
          Effect.suspend(() => {
            attempts += 1;
            return attempts <= busyFor ? Effect.succeed(false) : store.acquire(id, owner, ttlMs);
          }),
      },
      attempts: () => attempts,
    };
  };

  it.live("waits for a busy writer and then runs the interaction", () =>
    Effect.gen(function* () {
      const store = yield* MemoryStore.make(() => 1_000);
      const id = makeSessionId();
      yield* store.create(session(id));
      const busy = busyStore(store, 2);

      const result = yield* withLeaseWithin(busy.store, {
        sessionId: id,
        leaseTtlMs: 500,
        windowMs: 200,
        retryDelayMs: 1,
        use: () => Effect.succeed("ran"),
      });

      expect(Option.getOrUndefined(result)).toBe("ran");
      expect(busy.attempts()).toBe(3);
    }),
  );

  it.live("gives up at the deadline without running the body", () =>
    Effect.gen(function* () {
      const store = yield* MemoryStore.make(() => 1_000);
      const id = makeSessionId();
      yield* store.create(session(id));
      const busy = busyStore(store, Number.MAX_SAFE_INTEGER);
      let ran = false;

      const started = yield* Clock.currentTimeMillis;
      const result = yield* withLeaseWithin(busy.store, {
        sessionId: id,
        leaseTtlMs: 500,
        windowMs: 20,
        retryDelayMs: 2,
        use: () =>
          Effect.sync(() => {
            ran = true;
            return "ran";
          }),
      });
      const elapsed = (yield* Clock.currentTimeMillis) - started;

      expect(Option.isNone(result)).toBe(true);
      expect(ran).toBe(false);
      expect(elapsed).toBeGreaterThanOrEqual(15);
      expect(busy.attempts()).toBeGreaterThan(1);
    }),
  );
});

describe("error taxonomy", () => {
  const errorOf = (exit: Exit.Exit<unknown, unknown>): unknown =>
    Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined;

  it.effect("gives every store failure a stable code and a repair hint", () =>
    Effect.gen(function* () {
      const store = yield* MemoryStore.make(() => 1_000);
      const id = makeSessionId();
      yield* store.create(session(id));

      const conflict = errorOf(yield* Effect.exit(store.update(id, 99, (current) => current)));
      expect(conflict).toBeInstanceOf(SessionConflict);
      expect((conflict as SessionConflict).code).toBe(SessionErrorCode.conflict);
      expect((conflict as SessionConflict).repair).toBe(SessionRepair.conflict);

      const notFound = errorOf(
        yield* Effect.exit(store.update("missing", 0, (current) => current)),
      );
      expect((notFound as { code?: string }).code).toBe(SessionErrorCode.notFound);

      yield* store.close(id);
      const closed = errorOf(yield* Effect.exit(store.update(id, 1, (current) => current)));
      expect((closed as { code?: string }).code).toBe(SessionErrorCode.closed);

      const expiredId = makeSessionId();
      yield* store.create({ ...session(expiredId), expiresAt: 999 });
      const expired = errorOf(yield* Effect.exit(store.update(expiredId, 0, (current) => current)));
      expect((expired as { code?: string }).code).toBe(SessionErrorCode.expired);
      expect((expired as { repair?: string }).repair).toBe(SessionRepair.expired);
    }),
  );

  it.effect("refuses an eventually consistent store for concurrent writers", () =>
    Effect.gen(function* () {
      const store = yield* MemoryStore.make(() => 1_000);
      const eventual: MessageSessionStoreShape = { ...store, consistency: "eventual" };
      const result = errorOf(yield* Effect.exit(asStrongStore(eventual)));
      expect(result).toBeInstanceOf(SessionStoreInconsistent);
      expect((result as SessionStoreInconsistent).code).toBe(SessionErrorCode.inconsistentStore);
      expect((result as SessionStoreInconsistent).repair).toBe(SessionRepair.inconsistentStore);
      expect((yield* asStrongStore(store)).consistency).toBe("strong");
    }),
  );
});

describe("interaction ids", () => {
  it("round-trips the session, version and node key", () => {
    const id = makeSessionId();
    const encoded = encodeInteractionId(id, 12, "a3");
    expect(encoded.length).toBeLessThanOrEqual(100);
    expect(parseInteractionId(encoded)).toEqual({ sessionId: id, version: 12, key: "a3" });
  });

  it("keeps explicit custom ids as the key", () => {
    const parsed = parseInteractionId(encodeInteractionId("abc123", 0, "my.button"));
    expect(parsed).toEqual({ sessionId: "abc123", version: 0, key: "my.button" });
  });

  it("ignores foreign ids", () => {
    expect(parseInteractionId("my.button")).toBeUndefined();
    expect(parseInteractionId("ar1.short.not-base36.key")).toBeUndefined();
    expect(parseInteractionId(undefined)).toBeUndefined();
  });
});
