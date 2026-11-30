import { SessionConflict, type MessageSession, type MessageSessionStoreShape } from "@arona/core";
import { Cause, Effect, Exit, Option } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { d1SessionStore, migrateD1 } from "../d1";
import { kvSessionStore } from "../kv";
import { MemoryKV, SqliteD1 } from "./fakes";

const session = (id: string): MessageSession => ({
  id,
  version: 0,
  status: "active",
  component: "Counter",
  build: "test",
  props: { message: "hello" },
  state: { "/Counter": { count: 0 } },
  ephemeral: false,
  createdAt: 1,
  updatedAt: 1,
});

const lifecycle = (store: MessageSessionStoreShape) =>
  Effect.gen(function* () {
    const id = "session-1";
    yield* store.create(session(id));

    const found = yield* store.get(id);
    expect(Option.getOrUndefined(found)?.props).toEqual({ message: "hello" });

    const updated = yield* store.update(id, 0, (current) => ({
      ...current,
      status: "active",
      props: { message: "updated" },
    }));
    expect(updated.version).toBe(1);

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

    const attached = yield* store.attachMessage(id, {
      id: "message-1",
      channelId: "channel-1",
    });
    expect(attached.message?.id).toBe("message-1");

    const byMessage = yield* store.findByMessage("message-1");
    expect(Option.getOrUndefined(byMessage)).toBe(id);

    expect((yield* store.listActive).length).toBe(1);

    expect(yield* store.acquire(id, "owner-a", 1_000)).toBe(true);
    expect(yield* store.renew(id, "owner-a", 1_000)).toBe(true);
    expect(yield* store.renew(id, "owner-b", 1_000)).toBe(false);
    expect(yield* store.acquire(id, "owner-b", 1_000)).toBe(false);
    yield* store.release(id, "owner-a");
    expect(yield* store.acquire(id, "owner-b", 1_000)).toBe(true);
    yield* store.release(id, "owner-b");

    yield* store.close(id);
    expect(Option.getOrUndefined(yield* store.get(id))?.status).toBe("closed");

    expect(yield* store.sweep(Date.now())).toBe(1);
    expect(Option.isNone(yield* store.get(id))).toBe(true);
  });

describe("@arona/store-cloudflare", () => {
  it("runs the session lifecycle on D1 SQLite", async () => {
    const db = new SqliteD1();
    await Effect.runPromise(migrateD1(db));
    await Effect.runPromise(lifecycle(d1SessionStore(db)));
  });

  it("runs the session lifecycle on a KV namespace", async () => {
    await Effect.runPromise(lifecycle(kvSessionStore(new MemoryKV())));
  });
});
