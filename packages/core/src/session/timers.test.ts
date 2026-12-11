import { Effect, FileSystem, Layer, Option } from "effect";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { FileStore, MemoryStore } from "./index";
import type { MessageSession } from "./schema";
import type { TimerRecord } from "./schema";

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

describe("durable timer storage", () => {
  it.effect("round-trips timer records through the memory store", () =>
    Effect.gen(function* () {
      const store = yield* MemoryStore.make(() => 1_000);
      yield* store.create(session("memory"));

      const stored = yield* store.update("memory", 0, (current) => ({
        ...current,
        timers: ledger,
      }));

      expect(stored.version).toBe(1);
      expect(stored.timers).toEqual(ledger);
    }),
  );

  it.effect("round-trips timer records through the file store", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectory({ prefix: "arona-timers-" });
      yield* Effect.ensuring(
        Effect.gen(function* () {
          const store = yield* FileStore.make(directory, () => 1_000);
          yield* store.create(session("file"));
          yield* store.update("file", 0, (current) => ({ ...current, timers: ledger }));

          const stored = yield* store.get("file");
          expect(Option.getOrUndefined(stored)?.timers).toEqual(ledger);
        }),
        fs.remove(directory, { recursive: true, force: true }).pipe(Effect.orDie),
      );
    }).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))),
  );
});
