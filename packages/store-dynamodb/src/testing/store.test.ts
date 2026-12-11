import {
  MessageSessionStore,
  SessionAlreadyExists,
  SessionClosed,
  SessionConflict,
  SessionExpired,
  SessionLeaseLost,
  SessionNotFound,
  type MessageSession,
  type MessageSessionStoreShape,
  type TimerRecord,
} from "@arona/core";
import { Cause, Effect, Exit, Option } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { layer, make } from "../store";
import { makeFakeDynamo } from "./fake";

const fixture = (id: string, now: number, expiresAt?: number): MessageSession => ({
  id,
  version: 0,
  status: "pending",
  component: "Counter",
  build: "test",
  props: { n: 0 },
  ephemeral: false,
  createdAt: now,
  updatedAt: now,
  ...(expiresAt === undefined ? {} : { expiresAt }),
});

const errorOf = <A, E>(exit: Exit.Exit<A, E>): E | undefined =>
  Exit.isSuccess(exit) ? undefined : Option.getOrUndefined(Cause.findErrorOption(exit.cause));

const withStore = <A, E>(
  run: (store: MessageSessionStoreShape, clock: { now: number }) => Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.gen(function* () {
    const fake = yield* makeFakeDynamo();
    const clock = { now: 1_000 };
    return yield* run(make(fake.dynamo, { clock: () => clock.now }), clock);
  });

const lifecycle = (store: MessageSessionStoreShape, clock: { now: number }) =>
  Effect.gen(function* () {
    const id = "session-1";
    yield* store.create(fixture(id, clock.now));

    const duplicate = yield* Effect.exit(store.create(fixture(id, clock.now)));
    expect(errorOf(duplicate)).toBeInstanceOf(SessionAlreadyExists);

    const found = yield* store.get(id);
    expect(Option.getOrUndefined(found)?.props).toEqual({ n: 0 });

    const updated = yield* store.update(id, 0, (current) => ({
      ...current,
      props: { n: 1 },
    }));
    expect(updated.version).toBe(1);
    expect(updated.status).toBe("active");

    const stale = yield* Effect.exit(
      store.update(id, 0, (current) => ({ ...current, props: { n: 2 } })),
    );
    expect(errorOf(stale)).toBeInstanceOf(SessionConflict);

    const withState = yield* store.setState(id, 1, { "/Counter": { count: 1 } });
    expect(withState.version).toBe(1);
    expect(withState.state).toEqual({ "/Counter": { count: 1 } });

    const attached = yield* store.attachMessage(id, { id: "message-1", channelId: "channel-1" });
    expect(attached.message).toEqual({ id: "message-1", channelId: "channel-1" });
    expect(Option.getOrUndefined(yield* store.findByMessage("message-1"))).toBe(id);
    expect(Option.isNone(yield* store.findByMessage("message-unknown"))).toBe(true);

    expect(yield* store.acquire(id, "owner-a", 1_000)).toBe(true);
    expect(yield* store.acquire(id, "owner-b", 1_000)).toBe(false);

    const foreign = yield* Effect.exit(
      store.update(id, 1, (current) => ({ ...current, props: { n: 3 } }), "owner-b"),
    );
    expect(errorOf(foreign)).toBeInstanceOf(SessionLeaseLost);
    const owned = yield* store.update(
      id,
      1,
      (current) => ({ ...current, props: { n: 3 } }),
      "owner-a",
    );
    expect(owned.version).toBe(2);

    expect(yield* store.renew(id, "owner-a", 1_000)).toBe(true);
    expect(yield* store.renew(id, "owner-b", 1_000)).toBe(false);
    yield* store.release(id, "owner-a");
    expect(yield* store.acquire(id, "owner-b", 1_000)).toBe(true);
    yield* store.release(id, "owner-b");

    yield* store.close(id);
    const closed = Option.getOrUndefined(yield* store.get(id));
    expect(closed?.status).toBe("closed");
    expect(closed?.version).toBe(3);
    const before = closed?.version ?? -1;
    yield* store.close(id);
    expect(Option.getOrUndefined(yield* store.get(id))?.version).toBe(before);

    const reopened = yield* Effect.exit(store.update(id, 3, (current) => current));
    expect(errorOf(reopened)).toBeInstanceOf(SessionClosed);

    const attachedAfterClose = yield* Effect.exit(store.attachMessage(id, { id: "message-2" }));
    expect(errorOf(attachedAfterClose)).toBeInstanceOf(SessionClosed);

    expect((yield* store.listActive({ limit: 10 })).sessions).toEqual([]);

    expect((yield* store.sweep(clock.now, { limit: 10 })).removed).toBe(1);
    expect(Option.isNone(yield* store.get(id))).toBe(true);
    expect(Option.isNone(yield* store.findByMessage("message-1"))).toBe(true);

    const gone = yield* Effect.exit(store.update(id, 4, (current) => current));
    expect(errorOf(gone)).toBeInstanceOf(SessionNotFound);

    const recreate = yield* store.create(fixture(id, clock.now));
    expect(recreate).toBeUndefined();
    expect(yield* store.get(id)).toEqual(
      Option.some({
        id,
        version: 0,
        status: "pending",
        component: "Counter",
        build: "test",
        props: { n: 0 },
        ephemeral: false,
        createdAt: clock.now,
        updatedAt: clock.now,
      }),
    );
  });

const expiry = (store: MessageSessionStoreShape, clock: { now: number }) =>
  Effect.gen(function* () {
    const id = "expiring";
    const expiresAt = clock.now + 10;
    yield* store.create(fixture(id, clock.now, expiresAt));

    expect(Option.getOrUndefined(yield* store.get(id))?.expiresAt).toBe(expiresAt);
    expect(yield* store.acquire(id, "owner-a", 1_000)).toBe(true);

    clock.now = expiresAt;

    const update = yield* Effect.exit(store.update(id, 0, (current) => current));
    expect(errorOf(update)).toBeInstanceOf(SessionExpired);

    const acquire = yield* Effect.exit(store.acquire(id, "owner-b", 1_000));
    expect(errorOf(acquire)).toBeInstanceOf(SessionExpired);

    expect((yield* store.listActive({ limit: 10 })).sessions).toEqual([]);
    expect((yield* store.sweep(clock.now, { limit: 10 })).removed).toBe(1);
    expect(Option.isNone(yield* store.get(id))).toBe(true);
  });

const paging = (store: MessageSessionStoreShape, clock: { now: number }) =>
  Effect.gen(function* () {
    for (const id of ["a", "b", "c", "d", "e"]) yield* store.create(fixture(id, clock.now));

    const first = yield* store.listActive({ limit: 2 });
    expect(first.sessions.map((session) => session.id)).toEqual(["a", "b"]);
    expect(first.cursor).toBeDefined();

    const second = yield* store.listActive({ limit: 2, cursor: first.cursor });
    expect(second.sessions.map((session) => session.id)).toEqual(["c", "d"]);
    expect(second.cursor).toBeDefined();

    const third = yield* store.listActive({ limit: 2, cursor: second.cursor });
    expect(third.sessions.map((session) => session.id)).toEqual(["e"]);
    expect(third.cursor).toBeUndefined();

    for (const id of ["a", "b", "c"]) yield* store.close(id);

    let cursor: string | undefined;
    const removed: Array<string> = [];
    do {
      const page = yield* store.sweep(clock.now, {
        limit: 2,
        ...(cursor === undefined ? {} : { cursor }),
      });
      removed.push(...Array.from({ length: page.removed }, () => "x"));
      cursor = page.cursor;
    } while (cursor !== undefined);
    expect(removed.length).toBe(3);

    const remaining = yield* store.listActive({ limit: 10 });
    expect(remaining.sessions.map((session) => session.id)).toEqual(["d", "e"]);
  });

const skipsInactiveIndexEntries = (store: MessageSessionStoreShape, clock: { now: number }) =>
  Effect.gen(function* () {
    yield* store.create(fixture("0-expired", clock.now, clock.now - 1));
    yield* store.create(fixture("1-pending", clock.now));
    yield* store.create(fixture("2-active", clock.now));
    yield* store.create(fixture("3-closed", clock.now));
    yield* store.close("3-closed");

    const first = yield* store.listActive({ limit: 2 });
    expect(first.sessions.map((session) => session.id)).toEqual(["1-pending", "2-active"]);
    expect(first.cursor).toBeUndefined();
  });

const messageReattach = (store: MessageSessionStoreShape, clock: { now: number }) =>
  Effect.gen(function* () {
    yield* store.create(fixture("s", clock.now));
    yield* store.attachMessage("s", { id: "message-old" });
    yield* store.attachMessage("s", { id: "message-new" });

    expect(Option.isNone(yield* store.findByMessage("message-old"))).toBe(true);
    expect(Option.getOrUndefined(yield* store.findByMessage("message-new"))).toBe("s");
  });

const timerLedger: ReadonlyArray<TimerRecord> = [
  { id: "close", kind: "after", dueAt: 5_000, message: { tag: "Close" } },
  { id: "tick", kind: "every", dueAt: 3_000, intervalMs: 3_000, message: { tag: "Tick" } },
];

const durableTimers = (store: MessageSessionStoreShape, clock: { now: number }) =>
  Effect.gen(function* () {
    yield* store.create(fixture("timers", clock.now));

    const updated = yield* store.update("timers", 0, (current) => ({
      ...current,
      timers: timerLedger,
    }));
    expect(updated.timers).toEqual(timerLedger);
    expect(Option.getOrUndefined(yield* store.get("timers"))?.timers).toEqual(timerLedger);

    const withState = yield* store.setState("timers", 1, { "/Counter": { count: 1 } });
    expect(withState.timers).toEqual(timerLedger);

    const attached = yield* store.attachMessage("timers", { id: "message-timers" });
    expect(attached.timers).toEqual(timerLedger);

    yield* store.close("timers");
    expect(Option.getOrUndefined(yield* store.get("timers"))?.timers).toEqual(timerLedger);

    yield* store.create(fixture("cleared", clock.now));
    yield* store.update("cleared", 0, (current) => ({ ...current, timers: timerLedger }));
    const cleared = yield* store.update("cleared", 1, (current) => ({
      ...current,
      timers: undefined,
    }));
    expect(cleared.timers).toBeUndefined();
    expect(Option.getOrUndefined(yield* store.get("cleared"))?.timers).toBeUndefined();
  });

describe("@arona/store-dynamodb", () => {
  it("tags the store as strongly consistent", () => {
    expect(make(Effect.runSync(makeFakeDynamo()).dynamo).consistency).toBe("strong");
  });

  it.effect("runs the session lifecycle with conditional writes", () =>
    withStore((store, clock) => lifecycle(store, clock)),
  );

  it.effect("expires by timestamp and TTL", () =>
    withStore((store, clock) => expiry(store, clock)),
  );

  it.effect("pages the active-session index in id order", () =>
    withStore((store, clock) => paging(store, clock)),
  );

  it.effect("skips expired and closed records while paging", () =>
    withStore((store, clock) => skipsInactiveIndexEntries(store, clock)),
  );

  it.effect("keeps exactly one message pointer per session", () =>
    withStore((store, clock) => messageReattach(store, clock)),
  );

  it.effect("persists durable timers across update, setState, attach and close", () =>
    withStore((store, clock) => durableTimers(store, clock)),
  );

  it.effect("labels the session row with a DynamoDB TTL", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeDynamo();
      const store = make(fake.dynamo, { clock: () => 1_000 });
      yield* store.create(fixture("ttl", 1_000, 61_500));

      const items = yield* fake.items;
      const row = items.find((item) => item["pk"] === "session#ttl");
      expect(row?.["ttl"]).toBe(62);
      expect(row?.["active"]).toBe("1");

      yield* store.close("ttl");
      const closed = (yield* fake.items).find((item) => item["pk"] === "session#ttl");
      expect(closed?.["active"]).toBeUndefined();
    }),
  );

  it.effect("provides the store through a Layer", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeDynamo();
      const program = Effect.gen(function* () {
        const store = yield* MessageSessionStore;
        yield* store.create(fixture("layer", 1_000));
        return yield* store.get("layer");
      });
      const found = yield* program.pipe(Effect.provide(layer(fake.dynamo, { clock: () => 1_000 })));
      expect(Option.getOrUndefined(found)?.id).toBe("layer");
    }),
  );
});
