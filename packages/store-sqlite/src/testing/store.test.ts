import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  MessageSessionStore,
  SessionConflict,
  type MessageSession,
  type MessageSessionStoreShape,
} from "@arona/core";
import { Cause, Effect, Exit, Option, Scope } from "effect";
import type { SqlClient } from "effect/sql";
import { describe, expect, it } from "vite-plus/test";
import { migrationsDir } from "../migrations";
import { layerFrom, layer, migrate, open, make } from "../sqlite";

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

const withClient = async <A>(
  filename: string,
  run: (client: SqlClient.SqlClient) => Promise<A>,
): Promise<A> => {
  const scope = Scope.makeUnsafe();
  const client = await Effect.runPromise(Effect.provideService(open(filename), Scope.Scope, scope));
  try {
    return await run(client);
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
};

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
      timers: [
        {
          id: "close",
          kind: "after",
          dueAt: 10,
          message: { _tag: "Closed" },
          firedAt: 10,
        },
      ],
    }));
    expect(updated.version).toBe(1);
    expect(Option.getOrUndefined(yield* store.get(id))?.timers).toEqual(updated.timers);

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

    expect((yield* store.listActive({ limit: 10 })).sessions.length).toBe(1);

    expect(yield* store.acquire(id, "owner-a", 1_000)).toBe(true);
    expect(yield* store.renew(id, "owner-a", 1_000)).toBe(true);
    expect(yield* store.renew(id, "owner-b", 1_000)).toBe(false);
    expect(yield* store.acquire(id, "owner-b", 1_000)).toBe(false);
    yield* store.release(id, "owner-a");
    expect(yield* store.acquire(id, "owner-b", 1_000)).toBe(true);
    yield* store.release(id, "owner-b");

    yield* store.close(id);
    expect(Option.getOrUndefined(yield* store.get(id))?.status).toBe("closed");

    expect((yield* store.sweep(Date.now(), { limit: 10 })).removed).toBe(1);
    expect(Option.isNone(yield* store.get(id))).toBe(true);
  });

const paging = (store: MessageSessionStoreShape) =>
  Effect.gen(function* () {
    for (const id of ["a", "b", "c", "d", "e"]) yield* store.create(session(id));

    const first = yield* store.listActive({ limit: 2 });
    expect(first.sessions.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(first.cursor).toBeDefined();

    const second = yield* store.listActive({ limit: 2, cursor: first.cursor });
    expect(second.sessions.map((entry) => entry.id)).toEqual(["c", "d"]);
    expect(second.cursor).toBeDefined();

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
  });

describe("@arona/store-sqlite", () => {
  it("pages active sessions and sweeps in bounded batches", async () => {
    await withClient(":memory:", async (client) => {
      await Effect.runPromise(migrate(client));
      await Effect.runPromise(paging(make(client)));
    });
  });

  it("runs the session lifecycle on SQLite", async () => {
    await withClient(":memory:", async (client) => {
      await Effect.runPromise(migrate(client));
      await Effect.runPromise(lifecycle(make(client)));
    });
  });

  it("keeps a session across a reopened file and a second migration", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "arona-sqlite-"));
    const filename = path.join(directory, "nested", "sessions.sqlite");
    try {
      await withClient(filename, async (client) => {
        const store = await Effect.runPromise(
          MessageSessionStore.pipe(Effect.provide(layerFrom(client, { migrate: true }))),
        );
        await Effect.runPromise(store.create(session("kept")));
      });

      const found = await withClient(filename, async (client) => {
        const again = await Effect.runPromise(
          MessageSessionStore.pipe(Effect.provide(layerFrom(client, { migrate: true }))),
        );
        return await Effect.runPromise(again.get("kept"));
      });
      expect(Option.getOrUndefined(found)?.props).toEqual({ message: "hello" });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("opens, migrates and closes a database with layer", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "arona-sqlite-"));
    const filename = path.join(directory, "nested", "scoped.sqlite");
    try {
      let opened: MessageSessionStoreShape | undefined;
      await Effect.runPromise(
        Effect.gen(function* () {
          const store = yield* MessageSessionStore;
          opened = store;
          yield* store.create(session("scoped"));
          const found = yield* store.get("scoped");
          expect(Option.getOrUndefined(found)?.id).toBe("scoped");
        }).pipe(Effect.provide(layer({ filename }))),
      );

      if (opened === undefined) throw new Error("The layer did not provide a store");
      const closed = await Effect.runPromiseExit(opened.get("scoped"));
      expect(Exit.isFailure(closed)).toBe(true);

      const reopened = await Effect.runPromise(
        Effect.gen(function* () {
          const again = yield* MessageSessionStore;
          return yield* again.get("scoped");
        }).pipe(Effect.provide(layer({ filename, migrate: false }))),
      );
      expect(Option.getOrUndefined(reopened)?.props).toEqual({ message: "hello" });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("ships the session schema migrations", () => {
    expect(existsSync(path.join(migrationsDir, "0001_message_sessions.sql"))).toBe(true);
    expect(existsSync(path.join(migrationsDir, "0002_session_leases.sql"))).toBe(true);
    expect(existsSync(path.join(migrationsDir, "0003_session_timers.sql"))).toBe(true);
  });
});
