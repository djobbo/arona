import { Deferred, Effect, Exit, Fiber } from "effect";
import { describe, expect, it } from "@effect/vitest";
import type { TimerRecord } from "../session/schema";
import { alreadyFired, makeTimers, Timer, upsertTimer, type TimersShape } from "./timers";

const bound = (
  options: Parameters<typeof makeTimers>[0],
  fired: Array<TimerRecord>,
): Effect.Effect<TimersShape> =>
  Effect.gen(function* () {
    const timers = makeTimers(options);
    yield* timers.bind((record) =>
      Effect.sync(() => {
        fired.push(record);
        return true;
      }),
    );
    return timers;
  });

const record = (overrides: Partial<TimerRecord> = {}): TimerRecord => ({
  id: "tick",
  kind: "every",
  dueAt: 30_000,
  intervalMs: 10_000,
  message: { tag: "Tick" },
  ...overrides,
});

const oneShot = (id: string, dueAt: number, firedAt?: number): TimerRecord => ({
  id,
  kind: "after",
  dueAt,
  message: {},
  ...(firedAt === undefined ? {} : { firedAt }),
});

describe("durable timers", () => {
  it.live("resolves after, every and at into absolute due times in due order", () =>
    Effect.gen(function* () {
      const fired: Array<TimerRecord> = [];
      const timers = yield* bound({ origin: 1_000, now: () => 1_000 }, fired);

      yield* Effect.forkScoped(timers.run(Timer.after("close", "1 hour", { tag: "A" })));
      yield* Effect.forkScoped(timers.run(Timer.every("tick", "30 seconds", { tag: "B" })));
      yield* Effect.forkScoped(timers.run(Timer.at("deadline", 5_000, { tag: "C" })));
      yield* Effect.sleep("5 millis");

      expect(timers.pending().map((timer) => [timer.id, timer.kind, timer.dueAt])).toEqual([
        ["deadline", "at", 5_000],
        ["tick", "every", 31_000],
        ["close", "after", 3_601_000],
      ]);
      expect(fired).toHaveLength(0);
    }).pipe(Effect.scoped),
  );

  it.live("orders equal due times by id", () =>
    Effect.gen(function* () {
      const fired: Array<TimerRecord> = [];
      const timers = yield* bound({ origin: 0, now: () => 0 }, fired);

      yield* timers.declare(Timer.at("b", 5_000, {}));
      yield* timers.declare(Timer.at("a", 5_000, {}));

      expect(timers.records().map((entry) => entry.id)).toEqual(["a", "b"]);
    }).pipe(Effect.scoped),
  );

  it.live("catches up an every timer that was never stored before a restart", () =>
    Effect.gen(function* () {
      const fired: Array<TimerRecord> = [];
      const timers = yield* bound({ origin: 0, now: () => 45_000 }, fired);

      yield* Effect.forkScoped(timers.run(Timer.every("tick", "30 seconds", { tag: "Tick" })));
      yield* Effect.sleep("5 millis");

      expect(fired).toHaveLength(1);
      expect(fired[0]?.firedAt).toBe(45_000);
      expect(timers.pending()[0]?.dueAt).toBe(60_000);
    }).pipe(Effect.scoped),
  );

  it.live("keeps a stored every timer on its next due time after a restart", () =>
    Effect.gen(function* () {
      const fired: Array<TimerRecord> = [];
      const stored = record({ dueAt: 60_000 });
      const timers = yield* bound({ origin: 0, records: [stored], now: () => 50_000 }, fired);

      yield* Effect.forkScoped(timers.run(Timer.every("tick", "10 seconds", { tag: "Tick" })));
      yield* Effect.sleep("5 millis");

      expect(fired).toHaveLength(0);
      expect(timers.pending()[0]?.dueAt).toBe(60_000);
    }).pipe(Effect.scoped),
  );

  it.live("fires an overdue restored one-shot once", () =>
    Effect.gen(function* () {
      const fired: Array<TimerRecord> = [];
      const stale = oneShot("close", 10);
      const timers = yield* bound({ origin: 0, records: [stale], now: () => 5_000 }, fired);

      yield* timers.resume(stale);
      yield* Effect.sleep("5 millis");
      yield* timers.resume(stale);
      yield* Effect.sleep("5 millis");

      expect(fired.map((entry) => entry.id)).toEqual(["close"]);
      expect(timers.restored()).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.live("does not restore a one-shot that already fired", () =>
    Effect.gen(function* () {
      const fired: Array<TimerRecord> = [];
      const done = oneShot("close", 10, 11);
      const timers = yield* bound({ origin: 0, records: [done], now: () => 5_000 }, fired);

      expect(timers.restored()).toEqual([]);
      yield* timers.resume(done);
      yield* Effect.sleep("5 millis");
      expect(fired).toEqual([]);
      expect(timers.pending()).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.live("retries an occurrence that did not happen instead of dropping it", () =>
    Effect.gen(function* () {
      const timers = makeTimers({ origin: 0, now: () => 0, retryDelayMs: 1 });
      const fired: Array<TimerRecord> = [];
      let attempts = 0;
      yield* timers.bind((entry) =>
        Effect.sync(() => {
          attempts += 1;
          if (attempts === 1) return false;
          fired.push(entry);
          return true;
        }),
      );

      yield* Effect.forkScoped(timers.run(Timer.after("once", 0, { tag: "Once" })));
      yield* Effect.sleep("200 millis");

      expect(attempts).toBeGreaterThanOrEqual(2);
      expect(fired.map((entry) => entry.id)).toEqual(["once"]);
    }).pipe(Effect.scoped),
  );

  it.live("advances every to its next due time and settles a one-shot", () =>
    Effect.gen(function* () {
      const fired: Array<TimerRecord> = [];
      let current = 0;
      const advancing = makeTimers({ origin: 0, now: () => current });
      yield* advancing.bind((entry) =>
        Effect.sync(() => {
          fired.push(entry);
          return true;
        }),
      );

      yield* Effect.forkScoped(advancing.run(Timer.after("once", 0, { tag: "Once" })));
      yield* Effect.sleep("5 millis");
      expect(fired.map((entry) => entry.id)).toEqual(["once"]);
      expect(fired[0]?.firedAt).toBe(0);
      expect(advancing.pending()).toEqual([]);

      const fiber = yield* Effect.forkScoped(
        advancing.run(Timer.every("every", "5 millis", { tag: "Every" })),
      );
      for (const step of [5, 10, 15]) {
        current = step;
        yield* Effect.sleep("6 millis");
      }
      yield* Fiber.interrupt(fiber);

      expect(fired.filter((entry) => entry.id === "every").length).toBeGreaterThanOrEqual(2);
      for (const entry of fired.filter((each) => each.id === "every")) {
        expect(entry.kind).toBe("every");
        expect(entry.intervalMs).toBe(5);
      }
    }).pipe(Effect.scoped),
  );

  it.live("cancels a waiting timer when its fiber is interrupted", () =>
    Effect.gen(function* () {
      const fired: Array<TimerRecord> = [];
      const timers = yield* bound({ origin: 0, now: () => 0 }, fired);

      const fiber = yield* Effect.forkScoped(timers.run(Timer.after("close", "1 hour", {})));
      yield* Effect.sleep("5 millis");
      expect(timers.pending().map((entry) => entry.id)).toEqual(["close"]);

      yield* Fiber.interrupt(fiber);
      expect(timers.pending()).toEqual([]);
      yield* Effect.sleep("5 millis");
      expect(fired).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.live("cancels a waiting timer by id", () =>
    Effect.gen(function* () {
      const fired: Array<TimerRecord> = [];
      const timers = yield* bound({ origin: 0, now: () => 0 }, fired);

      yield* Effect.forkScoped(timers.run(Timer.after("close", "1 hour", {})));
      yield* Effect.sleep("5 millis");
      yield* timers.cancel("close");
      yield* Effect.sleep("5 millis");

      expect(timers.pending()).toEqual([]);
      expect(timers.records()).toEqual([]);
      expect(fired).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.live("does not resurrect a timer cancelled while it is firing", () =>
    Effect.gen(function* () {
      const fired: Array<TimerRecord> = [];
      const gate = yield* Deferred.make<void>();
      let calls = 0;
      const timers = makeTimers({ origin: 0, now: () => 0, retryDelayMs: 1 });
      yield* timers.bind((entry) =>
        Effect.gen(function* () {
          calls += 1;
          if (calls === 1) yield* Deferred.await(gate);
          fired.push(entry);
          return true;
        }),
      );

      yield* Effect.forkScoped(timers.run(Timer.every("tick", "1 millis", {})));
      for (let attempt = 0; attempt < 200; attempt += 1) {
        if (timers.pending().some((entry) => entry.state === "firing")) break;
        yield* Effect.sleep("1 millis");
      }
      expect(timers.pending().some((entry) => entry.state === "firing")).toBe(true);

      yield* timers.cancel("tick");
      yield* Deferred.succeed(gate, undefined);
      yield* Effect.sleep("20 millis");

      expect(calls).toBe(1);
      expect(timers.records()).toEqual([]);
      expect(timers.pending()).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.live("rejects an invalid declaration", () =>
    Effect.gen(function* () {
      const timers = makeTimers({ origin: 0 });
      const exit = yield* Effect.exit(timers.run(Timer.every("bad", "0 seconds", {})));
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );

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
