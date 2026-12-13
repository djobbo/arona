import {
  MessageSessionStore,
  SessionStoreError,
  type MessageSession,
  type MessageSessionStoreShape,
} from "@arona/core";
import { Effect, Exit, FileSystem, Layer, Option, Path } from "effect";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import type { SqlClient } from "effect/sql";
import { describe, expect, it } from "@effect/vitest";
import { migrationsDir } from "../migrations";
import { layerFrom, layer, open } from "../sqlite";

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

describe("@arona/store-sqlite", () => {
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
