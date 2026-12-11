import { Effect, Layer, Ref } from "effect";
import { describe, expect, it } from "@effect/vitest";
import {
  Notifier,
  NotifierError,
  deliver,
  evaluateAndNotify,
  evaluateRules,
  makeNotifier,
  type Alert,
  type AlertRule,
} from "./alerts";
import { InspectorStore, makeMemoryStore, memoryLayer } from "./store";
import type { EventInput } from "./schema";

const useStore = <A, E>(
  effect: Effect.Effect<A, E, InspectorStore>,
): Effect.Effect<A, never, never> =>
  effect.pipe(Effect.provide(memoryLayer({ capacity: 500 })), Effect.orDie);

const event = (input: EventInput): EventInput => input;

const now = 1_000_000;

const seed = (store: InspectorStore["Service"]): Effect.Effect<void, never> =>
  Effect.gen(function* () {
    yield* store.record(event({ kind: "interaction", sessionId: "s1", timestamp: now - 4_000 }));
    yield* store.record(event({ kind: "interaction", sessionId: "s1", timestamp: now - 3_000 }));
    yield* store.record(event({ kind: "interaction", sessionId: "s2", timestamp: now - 2_000 }));
    yield* store.record(
      event({
        kind: "error",
        sessionId: "s1",
        errorCode: "render/failed",
        timestamp: now - 1_500,
      }),
    );
    yield* store.record(
      event({
        kind: "error",
        sessionId: "s2",
        errorCode: "render/failed",
        timestamp: now - 1_000,
      }),
    );
    yield* store.record(
      event({ kind: "render", sessionId: "s1", durationMs: 10, timestamp: now - 900 }),
    );
    yield* store.record(
      event({ kind: "render", sessionId: "s1", durationMs: 20, timestamp: now - 800 }),
    );
    yield* store.record(
      event({ kind: "render", sessionId: "s1", durationMs: 30, timestamp: now - 700 }),
    );
    yield* store.record(
      event({ kind: "render", sessionId: "s1", durationMs: 200, timestamp: now - 600 }),
    );
  }).pipe(Effect.orDie);

describe("alert evaluation", () => {
  it.effect("fires an error-rate alert above the threshold", () =>
    useStore(
      Effect.gen(function* () {
        const store = yield* InspectorStore;
        yield* seed(store);
        const rules: ReadonlyArray<AlertRule> = [
          {
            kind: "error-rate",
            id: "errors",
            threshold: 0.3,
            minSamples: 3,
            windowMs: 60_000,
          },
        ];
        const alerts = yield* evaluateRules(rules, { now });
        expect(alerts).toHaveLength(1);
        expect(alerts[0]?.kind).toBe("error-rate");
        expect(alerts[0]?.ruleId).toBe("errors");
        expect(alerts[0]?.value).toBeCloseTo(0.4, 5);
        expect(alerts[0]?.message).toContain("Error rate");
      }),
    ),
  );

  it.effect("does not fire below a threshold or with too few samples", () =>
    useStore(
      Effect.gen(function* () {
        const store = yield* InspectorStore;
        yield* seed(store);
        const tooHigh: ReadonlyArray<AlertRule> = [
          { kind: "error-rate", id: "high", threshold: 0.9, minSamples: 3, windowMs: 60_000 },
        ];
        expect(yield* evaluateRules(tooHigh, { now })).toHaveLength(0);

        const tooFew: ReadonlyArray<AlertRule> = [
          { kind: "error-rate", id: "few", threshold: 0.1, minSamples: 100, windowMs: 60_000 },
        ];
        expect(yield* evaluateRules(tooFew, { now })).toHaveLength(0);
      }),
    ),
  );

  it.effect("fires a latency alert for p95 but not for a passing p50", () =>
    useStore(
      Effect.gen(function* () {
        const store = yield* InspectorStore;
        yield* seed(store);
        const p95: ReadonlyArray<AlertRule> = [
          {
            kind: "latency",
            id: "slow",
            percentile: "p95",
            thresholdMs: 50,
            minSamples: 3,
            windowMs: 60_000,
          },
        ];
        const fired = yield* evaluateRules(p95, { now });
        expect(fired).toHaveLength(1);
        expect(fired[0]?.kind).toBe("latency");
        expect(fired[0]?.value).toBe(200);

        const p50: ReadonlyArray<AlertRule> = [
          {
            kind: "latency",
            id: "slow-p50",
            percentile: "p50",
            thresholdMs: 50,
            minSamples: 3,
            windowMs: 60_000,
          },
        ];
        expect(yield* evaluateRules(p50, { now })).toHaveLength(0);
      }),
    ),
  );

  it.effect("fires a stale-session alert when a session has no recent activity", () =>
    useStore(
      Effect.gen(function* () {
        const store = yield* InspectorStore;
        yield* store.record(
          event({ kind: "interaction", sessionId: "stale", timestamp: now - 120_000 }),
        );
        yield* store.record(
          event({ kind: "interaction", sessionId: "fresh", timestamp: now - 1_000 }),
        );
        const rules: ReadonlyArray<AlertRule> = [
          {
            kind: "stale-session",
            id: "stale",
            staleAfterMs: 60_000,
            minSessions: 1,
            windowMs: 600_000,
          },
        ];
        const alerts = yield* evaluateRules(rules, { now });
        expect(alerts).toHaveLength(1);
        expect(alerts[0]?.kind).toBe("stale-session");
        expect(alerts[0]?.value).toBe(1);

        const strict: ReadonlyArray<AlertRule> = [
          {
            kind: "stale-session",
            id: "strict",
            staleAfterMs: 60_000,
            minSessions: 2,
            windowMs: 600_000,
          },
        ];
        expect(yield* evaluateRules(strict, { now })).toHaveLength(0);
      }),
    ),
  );

  it.effect("delivers alerts through a pluggable notifier", () =>
    Effect.gen(function* () {
      const store = yield* makeMemoryStore();
      yield* seed(store);
      const received = yield* Ref.make<ReadonlyArray<Alert>>([]);
      const notifier = makeNotifier((alert) => Ref.update(received, (all) => [...all, alert]));
      const rules: ReadonlyArray<AlertRule> = [
        {
          kind: "error-rate",
          id: "errors",
          threshold: 0.3,
          minSamples: 3,
          windowMs: 60_000,
        },
      ];
      const result = yield* evaluateAndNotify(rules, { now }).pipe(
        Effect.provide(
          Layer.merge(Layer.succeed(InspectorStore, store), Layer.succeed(Notifier, notifier)),
        ),
      );
      expect(result).toEqual({ delivered: 1, failed: 0 });
      const alerts = yield* Ref.get(received);
      expect(alerts).toHaveLength(1);
    }).pipe(Effect.orDie),
  );

  it.effect("counts notifier failures without failing the run", () =>
    Effect.gen(function* () {
      const store = yield* makeMemoryStore();
      yield* seed(store);
      const notifier = makeNotifier(() => Effect.fail(new NotifierError({ message: "down" })));
      const rules: ReadonlyArray<AlertRule> = [
        {
          kind: "error-rate",
          id: "errors",
          threshold: 0.3,
          minSamples: 3,
          windowMs: 60_000,
        },
      ];
      const result = yield* evaluateAndNotify(rules, { now }).pipe(
        Effect.provide(
          Layer.merge(Layer.succeed(InspectorStore, store), Layer.succeed(Notifier, notifier)),
        ),
      );
      expect(result).toEqual({ delivered: 0, failed: 1 });
    }).pipe(Effect.orDie),
  );

  it.effect("delivers nothing when no rules fire", () =>
    Effect.gen(function* () {
      const result = yield* deliver([]).pipe(
        Effect.provide(
          Layer.succeed(
            Notifier,
            makeNotifier(() => Effect.void),
          ),
        ),
      );
      expect(result).toEqual({ delivered: 0, failed: 0 });
    }),
  );
});
