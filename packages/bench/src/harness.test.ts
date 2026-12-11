import { describe, expect, it } from "@effect/vitest";
import { Effect, Ref } from "effect";
import { measureEffect, measureSync, reportHeader } from "./harness";
import { seededRandom } from "./prng";
import { formatRow, percentile, summarize, TABLE_DIVIDER, TABLE_HEADER } from "./stats";

describe("percentile", () => {
  it("uses the nearest rank of the sorted sample", () => {
    expect(percentile([3, 1, 2], 0.5)).toBe(2);
    expect(percentile([3, 1, 2], 0.95)).toBe(3);
    expect(percentile([5], 0.5)).toBe(5);
  });

  it("clamps at the first and last sample", () => {
    expect(percentile([10, 20, 30], 0)).toBe(10);
    expect(percentile([10, 20, 30], 1)).toBe(30);
    expect(percentile([10, 20, 30], 1.5)).toBe(30);
  });

  it("returns NaN for an empty sample", () => {
    expect(Number.isNaN(percentile([], 0.5))).toBe(true);
  });
});

describe("summarize", () => {
  it("derives ops per second from the median", () => {
    const stats = summarize("example", 100, [1_000, 2_000, 3_000]);
    expect(stats.name).toBe("example");
    expect(stats.iterations).toBe(100);
    expect(stats.reps).toBe(3);
    expect(stats.p50Nanos).toBe(2_000);
    expect(stats.p95Nanos).toBe(3_000);
    expect(stats.opsPerSecond).toBe(500_000);
  });

  it("reports zero ops when the clock measured nothing", () => {
    expect(summarize("example", 1, [0]).opsPerSecond).toBe(0);
  });
});

describe("formatRow", () => {
  it("renders microseconds and a formatted ops value", () => {
    const row = formatRow(summarize("example", 10, [1_500, 2_500]));
    expect(row).toBe("| example | 10 | 1.50 | 2.50 | 666,667 |");
  });

  it("matches the documented table header", () => {
    expect(TABLE_HEADER).toContain("p50 µs");
    expect(TABLE_DIVIDER).toContain("---:");
  });
});

describe("seededRandom", () => {
  it("replays the same sequence for the same seed", () => {
    const first = seededRandom(42);
    const second = seededRandom(42);
    const left = Array.from({ length: 8 }, () => first.next());
    const right = Array.from({ length: 8 }, () => second.next());
    expect(left).toEqual(right);
  });

  it("differs for a different seed", () => {
    const left = seededRandom(1);
    const right = seededRandom(2);
    expect(left.next()).not.toBe(right.next());
  });

  it("stays inside the requested range", () => {
    const random = seededRandom(7);
    for (let index = 0; index < 500; index++) {
      const value = random.next();
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
      const integer = random.int(10);
      expect(integer).toBeGreaterThanOrEqual(0);
      expect(integer).toBeLessThan(10);
      const between = random.between(5, 9);
      expect(between).toBeGreaterThanOrEqual(5);
      expect(between).toBeLessThan(9);
    }
  });
});

describe("harness", () => {
  it.live("runs setup once per sample plus warmup and times only the body", () =>
    Effect.gen(function* () {
      let setups = 0;
      let bodies = 0;
      const stats = yield* measureSync(
        { name: "counter", iterations: 4, reps: 3, warmupReps: 1 },
        () => {
          setups += 1;
          return undefined;
        },
        () => {
          bodies += 1;
        },
      );
      expect(stats.reps).toBe(3);
      expect(stats.iterations).toBe(4);
      expect(setups).toBe(4);
      expect(bodies).toBe(16);
      expect(stats.p50Nanos).toBeGreaterThan(0);
      expect(stats.opsPerSecond).toBeGreaterThan(0);
    }),
  );

  it.live("gives each sample fresh state", () =>
    Effect.gen(function* () {
      const seen: Array<number> = [];
      const stats = yield* measureSync(
        { name: "fresh", iterations: 2, reps: 3, warmupReps: 0 },
        () => ({ value: 0 }),
        (state) => {
          state.value += 1;
          seen.push(state.value);
        },
      );
      expect(stats.reps).toBe(3);
      expect(seen).toEqual([1, 2, 1, 2, 1, 2]);
    }),
  );

  it.live("measures an Effect body", () =>
    Effect.gen(function* () {
      const runs = yield* Ref.make(0);
      const stats = yield* measureEffect(
        { name: "effect", iterations: 3, reps: 2, warmupReps: 1 },
        Ref.make(0),
        (counter) =>
          Ref.update(counter, (count) => count + 1).pipe(
            Effect.flatMap(() => Ref.update(runs, (count) => count + 1)),
            Effect.asVoid,
          ),
      );
      expect(stats.reps).toBe(2);
      expect(yield* Ref.get(runs)).toBe(9);
      expect(stats.p50Nanos).toBeGreaterThan(0);
    }),
  );

  it.live("prints the table header", () =>
    Effect.gen(function* () {
      expect(yield* Effect.exit(reportHeader)).toBeDefined();
    }),
  );
});
