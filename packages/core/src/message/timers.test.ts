import { Effect, Fiber } from "effect";
import { describe, expect, it } from "vite-plus/test";
import type { TimerRecord } from "../session/schema";
import { alreadyFired, makeTimers, Timer, upsertTimer } from "./timers";

describe("durable timers", () => {
  it("resolves after, every and at into absolute due times", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const timers = makeTimers({ origin: 1_000, now: () => 1_000 });
          const fired: Array<TimerRecord> = [];
          yield* timers.bind((record) =>
            Effect.sync(() => {
              fired.push(record);
              return true;
            }),
          );

          yield* Effect.forkScoped(timers.run(Timer.after("close", "1 hour", { tag: "A" })));
          yield* Effect.forkScoped(timers.run(Timer.every("tick", "30 seconds", { tag: "B" })));
          yield* Effect.forkScoped(timers.run(Timer.at("deadline", 5_000, { tag: "C" })));
          yield* Effect.sleep("10 millis");

          const pending = timers.pending();
          expect(pending.map((timer) => [timer.id, timer.kind, timer.dueAt])).toEqual([
            ["deadline", "at", 5_000],
            ["tick", "every", 31_000],
            ["close", "after", 3_601_000],
          ]);
          expect(fired).toHaveLength(0);
        }),
      ),
    ));

  it("catches up an every timer that was never stored before a restart", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          // Session created at t=0, resumed at t=45s with an unpersisted
          // 30s interval. The tick due at t=30s must fire immediately.
          const timers = makeTimers({ origin: 0, now: () => 45_000 });
          const fired: Array<TimerRecord> = [];
          yield* timers.bind((record) =>
            Effect.sync(() => {
              fired.push(record);
              return true;
            }),
          );

          yield* Effect.forkScoped(timers.run(Timer.every("tick", "30 seconds", { tag: "Tick" })));
          yield* Effect.sleep("10 millis");

          expect(fired).toHaveLength(1);
          expect(fired[0]?.firedAt).toBe(45_000);
          expect(timers.pending()[0]?.dueAt).toBe(60_000);
        }),
      ),
    ));

  it("retries an occurrence that did not happen instead of dropping it", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const timers = makeTimers({ origin: 0, retryDelayMs: 5 });
          const fired: Array<TimerRecord> = [];
          let attempts = 0;
          yield* timers.bind((record) =>
            Effect.sync(() => {
              attempts += 1;
              if (attempts === 1) return false;
              fired.push(record);
              return true;
            }),
          );

          yield* Effect.forkScoped(timers.run(Timer.after("once", 0, { tag: "Once" })));
          yield* Effect.sleep("40 millis");

          expect(attempts).toBeGreaterThanOrEqual(2);
          expect(fired.map((record) => record.id)).toEqual(["once"]);
        }),
      ),
    ));

  it("fires a one-shot once and advances every to its next due time", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const timers = makeTimers({ origin: 0 });
          const fired: Array<TimerRecord> = [];
          yield* timers.bind((record) =>
            Effect.sync(() => {
              fired.push(record);
              return true;
            }),
          );

          yield* Effect.forkScoped(timers.run(Timer.after("once", 0, { tag: "Once" })));
          yield* Effect.sleep("10 millis");
          expect(fired.map((record) => record.id)).toEqual(["once"]);
          expect(fired[0]?.firedAt).toBeTypeOf("number");

          const every = yield* Effect.forkScoped(
            timers.run(Timer.every("every", "5 millis", { tag: "Every" })),
          );
          yield* Effect.sleep("18 millis");
          yield* Fiber.interrupt(every);

          expect(fired.filter((record) => record.id === "every").length).toBeGreaterThanOrEqual(2);
          for (const record of fired.filter((each) => each.id === "every")) {
            expect(record.kind).toBe("every");
            expect(record.intervalMs).toBe(5);
          }
        }),
      ),
    ));

  it("keeps a fired one-shot out of pending and skips it on the next run", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const timers = makeTimers({ origin: 0 });
          const fired: Array<TimerRecord> = [];
          yield* timers.bind((record) =>
            Effect.sync(() => {
              fired.push(record);
              return true;
            }),
          );

          yield* Effect.forkScoped(timers.run(Timer.at("at", 0, { tag: "At" })));
          yield* Effect.sleep("10 millis");
          yield* Effect.forkScoped(timers.run(Timer.at("at", 0, { tag: "At" })));
          yield* Effect.sleep("10 millis");

          expect(fired).toHaveLength(1);
          expect(timers.pending()).toEqual([]);
        }),
      ),
    ));

  it("detects an occurrence another writer already advanced", () => {
    const fired: TimerRecord = {
      id: "close",
      kind: "after",
      dueAt: 1,
      message: {},
      firedAt: 2,
    };
    const advanced: TimerRecord = { ...fired, firedAt: 3 };
    expect(alreadyFired(fired, advanced)).toBe(true);
    expect(alreadyFired(undefined, advanced)).toBe(false);

    const every: TimerRecord = {
      id: "tick",
      kind: "every",
      dueAt: 10,
      intervalMs: 10,
      message: {},
    };
    expect(alreadyFired(every, { ...every, dueAt: 20 })).toBe(false);
    expect(alreadyFired({ ...every, dueAt: 20 }, { ...every, dueAt: 20 })).toBe(true);
    expect(upsertTimer([every], { ...every, dueAt: 20 })).toEqual([{ ...every, dueAt: 20 }]);
  });
});
