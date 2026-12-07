import {
  MessageSessionStore,
  SessionConflict,
  SessionStoreError,
  type MessageSession,
  type MessageSessionStoreShape,
} from "@arona/core";
import { Cause, Effect, Exit, FileSystem, Layer, Option, Path } from "effect";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import type { SqlClient } from "effect/sql";
import { describe, expect, it } from "@effect/vitest";
import { migrationsDir } from "../migrations";
import { layerFrom, layer, migrate, open, make } from "../sqlite";

const nodeLayers = Layer.merge(NodeFileSystem.layer, NodePath.layer);
const fs = Effect.runSync(Effect.service(FileSystem.FileSystem).pipe(Effect.provide(nodeLayers)));
const path = Effect.runSync(Effect.service(Path.Path).pipe(Effect.provide(nodeLayers)));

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

const withClient = <A, E>(
  filename: string,
  run: (client: SqlClient.SqlClient) => Effect.Effect<A, E>,
): Effect.Effect<A, E | SessionStoreError> =>
  Effect.scoped(
    Effect.gen(function* () {
      const client = yield* open(filename);
      return yield* run(client);
    }),
  );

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
  it.effect("pages active sessions and sweeps in bounded batches", () =>
    withClient(":memory:", (client) =>
      Effect.gen(function* () {
        yield* migrate(client);
        yield* paging(make(client));
      }),
    ),
  );

  it.effect("runs the session lifecycle on SQLite", () =>
    withClient(":memory:", (client) =>
      Effect.gen(function* () {
        yield* migrate(client);
        yield* lifecycle(make(client));
      }),
    ),
  );

  it.live("keeps a session across a reopened file and a second migration", () =>
    Effect.gen(function* () {
      const directory = yield* fs.makeTempDirectory({ prefix: "arona-sqlite-" });
      const filename = path.join(directory, "nested", "sessions.sqlite");
      yield* Effect.ensuring(
        Effect.gen(function* () {
          yield* withClient(filename, (client) =>
            Effect.gen(function* () {
              const store = yield* MessageSessionStore.pipe(
                Effect.provide(layerFrom(client, { migrate: true })),
              );
              yield* store.create(session("kept"));
            }),
          );

          const found = yield* withClient(filename, (client) =>
            Effect.gen(function* () {
              const again = yield* MessageSessionStore.pipe(
                Effect.provide(layerFrom(client, { migrate: true })),
              );
              return yield* again.get("kept");
            }),
          );
          expect(Option.getOrUndefined(found)?.props).toEqual({ message: "hello" });
        }),
        fs.remove(directory, { recursive: true, force: true }).pipe(Effect.orDie),
      );
    }),
  );

  it.live("opens, migrates and closes a database with layer", () =>
    Effect.gen(function* () {
      const directory = yield* fs.makeTempDirectory({ prefix: "arona-sqlite-" });
      const filename = path.join(directory, "nested", "scoped.sqlite");
      yield* Effect.ensuring(
        Effect.gen(function* () {
          let opened: MessageSessionStoreShape | undefined;
          yield* Effect.gen(function* () {
            const store = yield* MessageSessionStore;
            opened = store;
            yield* store.create(session("scoped"));
            const found = yield* store.get("scoped");
            expect(Option.getOrUndefined(found)?.id).toBe("scoped");
          }).pipe(Effect.provide(layer({ filename })));

          if (opened === undefined) return yield* Effect.die("The layer did not provide a store");
          const closed = yield* Effect.exit(opened.get("scoped"));
          expect(Exit.isFailure(closed)).toBe(true);

          const reopened = yield* Effect.gen(function* () {
            const again = yield* MessageSessionStore;
            return yield* again.get("scoped");
          }).pipe(Effect.provide(layer({ filename, migrate: false })));
          expect(Option.getOrUndefined(reopened)?.props).toEqual({ message: "hello" });
        }),
        fs.remove(directory, { recursive: true, force: true }).pipe(Effect.orDie),
      );
    }),
  );

  it.effect("ships the session schema migrations", () =>
    Effect.gen(function* () {
      const exists = (name: string) => fs.exists(path.join(migrationsDir, name));
      expect(yield* exists("0001_message_sessions.sql")).toBe(true);
      expect(yield* exists("0002_session_leases.sql")).toBe(true);
    }),
  );
});
