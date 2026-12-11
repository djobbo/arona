import { Cause, Effect, Exit, Option } from "effect";
import { SqlClient } from "effect/sql";
import { SqliteClient } from "@effect/sql-sqlite-node";
import { describe, expect, it } from "@effect/vitest";
import {
  MemoryStore,
  WorkflowRunConflict,
  makeSqlWorkflowRunStore,
  migrateSqlWorkflowStore,
  type WorkflowRun,
  type WorkflowRunStoreShape,
} from "./index";

const run = (id: string, overrides: Partial<WorkflowRun> = {}): WorkflowRun => ({
  id,
  definition: "test",
  definitionVersion: 1,
  version: 0,
  status: "running",
  input: { userId: id },
  context: { step: 0 },
  current: { name: "create", attempt: 0, phase: "ready" },
  history: [],
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

const storeSpec = (store: WorkflowRunStoreShape) =>
  Effect.gen(function* () {
    const id = "run-1";
    yield* store.create(run(id));
    const created = yield* store.get(id);
    expect(Option.getOrUndefined(created)?.definition).toBe("test");

    const duplicate = yield* Effect.exit(store.create(run(id)));
    expect(Exit.isFailure(duplicate)).toBe(true);

    const updated = yield* store.update(id, 0, (current) => ({
      ...current,
      status: "waiting",
      current: { name: "approve", attempt: 0, phase: "waiting", deadline: 50 },
      message: { id: "message-1", channelId: "channel-1" },
      updatedAt: 2,
    }));
    expect(updated.version).toBe(1);
    expect(updated.status).toBe("waiting");
    expect(Option.getOrUndefined(yield* store.findByMessage("message-1"))).toBe(id);

    const conflict = yield* Effect.exit(
      store.update(id, 0, (current) => ({ ...current, updatedAt: 3 })),
    );
    expect(Exit.isFailure(conflict)).toBe(true);
    if (Exit.isFailure(conflict)) {
      expect(Option.getOrUndefined(Cause.findErrorOption(conflict.cause))).toBeInstanceOf(
        WorkflowRunConflict,
      );
    }

    const due = yield* store.listDue(60, { limit: 10 });
    expect(due.runs.map((entry) => entry.id)).toEqual([id]);
    expect((yield* store.listDue(10, { limit: 10 })).runs).toHaveLength(0);

    for (const name of ["a", "b", "c", "d", "e"]) {
      yield* store.create(run(name));
    }
    const active = yield* store.listActive({ limit: 2 });
    expect(active.runs.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(active.cursor).toBeDefined();
    const next = yield* store.listActive({ limit: 10, cursor: active.cursor });
    expect(next.runs.map((entry) => entry.id)).toEqual(["c", "d", "e", id]);
    expect(next.cursor).toBeUndefined();

    for (let index = 0; index < 5; index += 1) {
      yield* store.create(run(`0t${index}`, { status: "completed", updatedAt: 1 }));
    }
    const firstSweep = yield* store.sweep(5, { limit: 2 });
    expect(firstSweep.removed).toBe(2);
    expect(firstSweep.cursor).toBeDefined();
    const secondSweep = yield* store.sweep(5, { limit: 10, cursor: firstSweep.cursor });
    expect(secondSweep.removed).toBe(3);
    expect(Option.getOrUndefined(yield* store.get(id))?.status).toBe("waiting");
  });

describe("workflow run store", () => {
  it.effect("implements CAS, pages and sweeps in memory", () =>
    Effect.gen(function* () {
      const store = yield* MemoryStore.make;
      yield* storeSpec(store);
    }),
  );

  it.effect("implements the same contract on Effect SQL", () =>
    Effect.gen(function* () {
      const client = yield* SqlClient.SqlClient;
      yield* migrateSqlWorkflowStore(client);
      const store = makeSqlWorkflowRunStore(client);
      yield* storeSpec(store);
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("serializes concurrent writers with compare-and-set", () =>
    Effect.gen(function* () {
      const store = yield* MemoryStore.make;
      yield* store.create(run("cas"));
      const outcomes = yield* Effect.forEach(
        [
          store.update("cas", 0, (current) => ({ ...current, updatedAt: 2 })),
          store.update("cas", 0, (current) => ({ ...current, updatedAt: 3 })),
        ],
        (effect) => Effect.exit(effect),
        { concurrency: 2 },
      );
      const successes = outcomes.filter((exit) => Exit.isSuccess(exit));
      expect(successes).toHaveLength(1);
      const stored = Option.getOrUndefined(yield* store.get("cas"));
      expect(stored?.version).toBe(1);
    }),
  );

  it.effect("clamps page limits", () =>
    Effect.gen(function* () {
      const store = yield* MemoryStore.make;
      for (let index = 0; index < 5; index += 1) {
        yield* store.create(run(`page-${index}`));
      }
      const page = yield* store.listActive({ limit: 100_000 });
      expect(page.runs).toHaveLength(5);
    }),
  );

  it.effect("removes only terminal runs during a sweep", () =>
    Effect.gen(function* () {
      const store = yield* MemoryStore.make;
      yield* store.create(run("active"));
      yield* store.create(run("done", { status: "completed", updatedAt: 10 }));
      const report = yield* store.sweep(20, { limit: 10 });
      expect(report.removed).toBe(1);
      expect(Option.isSome(yield* store.get("active"))).toBe(true);
      expect(Option.isNone(yield* store.get("done"))).toBe(true);
    }),
  );
});
