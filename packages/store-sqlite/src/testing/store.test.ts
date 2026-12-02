import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  MessageSessionStore,
  SessionConflict,
  type MessageSession,
  type MessageSessionStoreShape,
} from "@arona/core";
import { Cause, Effect, Exit, Option } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { migrationsDir } from "../migrations";
import {
  layerSqlite,
  layerSqliteFile,
  migrateSqlite,
  openSqlite,
  sqliteSessionStore,
} from "../sqlite";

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
    const db = openSqlite(":memory:");
    try {
      await Effect.runPromise(migrateSqlite(db));
      await Effect.runPromise(paging(sqliteSessionStore(db)));
    } finally {
      db.close();
    }
  });

  it("runs the session lifecycle on SQLite", async () => {
    const db = openSqlite(":memory:");
    try {
      await Effect.runPromise(migrateSqlite(db));
      await Effect.runPromise(lifecycle(sqliteSessionStore(db)));
    } finally {
      db.close();
    }
  });

  it("keeps a session across a reopened file and a second migration", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "arona-sqlite-"));
    const filename = path.join(directory, "nested", "sessions.sqlite");
    try {
      const db = openSqlite(filename);
      const store = await Effect.runPromise(
        MessageSessionStore.pipe(Effect.provide(layerSqlite(db, { migrate: true }))),
      );
      await Effect.runPromise(store.create(session("kept")));
      db.close();

      const reopened = openSqlite(filename);
      const again = await Effect.runPromise(
        MessageSessionStore.pipe(Effect.provide(layerSqlite(reopened, { migrate: true }))),
      );
      const found = await Effect.runPromise(again.get("kept"));
      expect(Option.getOrUndefined(found)?.props).toEqual({ message: "hello" });
      reopened.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("opens, migrates and closes a database with layerSqliteFile", async () => {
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
        }).pipe(Effect.provide(layerSqliteFile(filename))),
      );

      if (opened === undefined) throw new Error("The layer did not provide a store");
      const closed = await Effect.runPromiseExit(opened.get("scoped"));
      expect(Exit.isFailure(closed)).toBe(true);

      const reopened = await Effect.runPromise(
        Effect.gen(function* () {
          const again = yield* MessageSessionStore;
          return yield* again.get("scoped");
        }).pipe(Effect.provide(layerSqliteFile(filename, { migrate: false }))),
      );
      expect(Option.getOrUndefined(reopened)?.props).toEqual({ message: "hello" });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("ships the session schema migrations", () => {
    expect(existsSync(path.join(migrationsDir, "0001_message_sessions.sql"))).toBe(true);
    expect(existsSync(path.join(migrationsDir, "0002_session_leases.sql"))).toBe(true);
  });
});
