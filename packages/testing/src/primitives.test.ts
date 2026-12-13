import { Effect, Option } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { FakeClock } from "./clock";
import { FakeScheduler } from "./scheduler";
import { makeFakeSessionStore } from "./session-store";

describe("fake clock", () => {
  it.effect("moves time explicitly and exposes a synchronous view", () =>
    Effect.gen(function* () {
      const clock = yield* FakeClock.pipe(Effect.provide(FakeClock.layer(1_000)));
      expect(clock.current()).toBe(1_000);
      yield* clock.advance(500);
      expect(yield* clock.now).toBe(1_500);
      expect(clock.current()).toBe(1_500);
      yield* clock.set(42);
      expect(clock.current()).toBe(42);
    }),
  );
});

describe("fake scheduler", () => {
  it.effect("runs deferred tasks in insertion order and can stop", () =>
    Effect.gen(function* () {
      const scheduler = yield* FakeScheduler.pipe(Effect.provide(FakeScheduler.layer()));
      const ran: Array<string> = [];
      yield* scheduler.schedule(
        "first",
        Effect.sync(() => void ran.push("first")),
      );
      yield* scheduler.schedule(
        "second",
        Effect.sync(() => void ran.push("second")),
      );
      expect(yield* scheduler.pending).toEqual(["first", "second"]);
      expect(yield* scheduler.runNext).toBe(true);
      expect(ran).toEqual(["first"]);
      expect(yield* scheduler.pending).toEqual(["second"]);
      expect(yield* scheduler.runAll).toBe(1);
      expect(ran).toEqual(["first", "second"]);
      expect(yield* scheduler.runNext).toBe(false);
    }),
  );

  it.effect("runs tasks scheduled by a running task", () =>
    Effect.gen(function* () {
      const scheduler = yield* FakeScheduler.pipe(Effect.provide(FakeScheduler.layer()));
      const ran: Array<string> = [];
      yield* scheduler.schedule(
        "outer",
        scheduler.schedule(
          "inner",
          Effect.sync(() => void ran.push("inner")),
        ),
      );
      expect(yield* scheduler.runAll).toBe(2);
      expect(ran).toEqual(["inner"]);
    }),
  );
});

describe("fake session store", () => {
  it.effect("seeds sessions and advances expiry with its clock", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeSessionStore({ start: 1_000 });
      yield* fake.seed([
        {
          id: "session-a",
          version: 0,
          status: "pending",
          component: "Counter",
          build: "test",
          props: {},
          state: undefined,
          ephemeral: false,
          createdAt: 1_000,
          updatedAt: 1_000,
          expiresAt: 1_500,
        },
      ]);
      const found = yield* fake.store.get("session-a");
      expect(Option.isSome(found)).toBe(true);
      const swept = yield* Effect.gen(function* () {
        yield* fake.advance(1_000);
        return yield* fake.store.sweep(yield* fake.now);
      });
      expect(swept.removed).toBe(1);
    }),
  );
});
