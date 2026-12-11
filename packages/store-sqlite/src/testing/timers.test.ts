import { migrate, make, open } from "../sqlite";
import { migrationsDir } from "../migrations";
import type { MessageSession, TimerRecord } from "@arona/core";
import { Effect, FileSystem, Layer, Option, Path } from "effect";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";

const session = (id: string): MessageSession => ({
  id,
  version: 0,
  status: "active",
  component: "Counter",
  build: "test",
  props: { message: "hello" },
  ephemeral: false,
  createdAt: 1,
  updatedAt: 1,
});

const ledger: ReadonlyArray<TimerRecord> = [
  { id: "tick", kind: "every", dueAt: 30_000, intervalMs: 10_000, message: { tag: "Tick" } },
  { id: "close", kind: "after", dueAt: 60_000, message: { tag: "Closed" } },
];

describe("@arona/store-sqlite durable timers", () => {
  it.effect("persists and decodes the timer ledger", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const client = yield* open(":memory:");
        yield* migrate(client);
        const store = make(client);
        yield* store.create(session("sqlite"));
        yield* store.update("sqlite", 0, (current) => ({ ...current, timers: ledger }));

        const stored = yield* store.get("sqlite");
        expect(Option.getOrUndefined(stored)?.timers).toEqual(ledger);
        expect(Option.getOrUndefined(stored)?.version).toBe(1);
      }),
    ),
  );

  it.effect("ships the timer migration", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      expect(yield* fs.exists(path.join(migrationsDir, "0003_session_timers.sql"))).toBe(true);
    }).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))),
  );
});
