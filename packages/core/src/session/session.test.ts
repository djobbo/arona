import { Cause, Effect, Exit, Option } from "effect";
import { withLease, withSessionLease } from "./lease";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { layerFileNode } from "./node";
import {
  MessageSessionStore,
  SessionConflict,
  SessionLeaseLost,
  SessionStoreError,
  type MessageSession,
  type MessageSessionStoreShape,
  encodeInteractionId,
  layerMemory,
  makeMemoryStore,
  makeSessionId,
  parseInteractionId,
} from "./index";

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
  Effect.runPromise(program.pipe(Effect.provide(layerMemory())));

const inFile = <A, E>(directory: string, program: Effect.Effect<A, E, MessageSessionStore>) =>
  Effect.runPromise(program.pipe(Effect.provide(layerFileNode(directory))));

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
  it("pages active sessions and sweeps in bounded batches", async () => {
    await inMemory(pagination);

    const directory = await mkdtemp(join(tmpdir(), "arona-sessions-"));
    try {
      await inFile(directory, pagination);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects a write when the caller does not hold the lease", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* makeMemoryStore(() => 5_000);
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
    ));

  it("observes a lost renewal before the leased body finishes", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* makeMemoryStore(() => 5_000);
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
    ));

  it("keeps renewing after one transient store failure", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* makeMemoryStore(() => 5_000);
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
    ));

  it("reports a lease lost when renewals keep failing past its TTL", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* makeMemoryStore(() => 5_000);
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
    ));

  it("reads the lease store from context", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* MessageSessionStore;
        const id = makeSessionId();
        yield* store.create(session(id));
        const claimed = yield* withLease({
          sessionId: id,
          leaseTtlMs: 1_000,
          use: () => Effect.succeed("leased"),
        });
        return Option.getOrUndefined(claimed);
      }).pipe(Effect.provide(layerMemory())),
    ).then((value) => expect(value).toBe("leased")));

  it("supports the lifecycle in memory", async () => {
    await inMemory(
      Effect.gen(function* () {
        yield* exercise(yield* MessageSessionStore);
      }),
    );
  });

  it("supports the lifecycle in a file", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arona-sessions-"));
    try {
      await inFile(
        directory,
        Effect.gen(function* () {
          yield* exercise(yield* MessageSessionStore);
        }),
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects a stale update", async () => {
    await inMemory(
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
    );
  });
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
