import { Clock, Console, Effect } from "effect";
import { formatRow, summarize, TABLE_DIVIDER, TABLE_HEADER, type BenchStats } from "./stats";

/**
 * A benchmark is a body executed `iterations` times per sample, repeated
 * `reps` times. The harness reports the per-sample distribution, so a single
 * GC pause or scheduler hiccup cannot move the median.
 *
 * `setup` runs outside the timed region and gives each sample fresh state: a
 * store with a fixed size, a tree that has not been mutated, a pre-built
 * lookup table. Without that, a create benchmark would measure a map growing
 * across samples.
 */
export interface BenchOptions {
  readonly name: string;
  /** Body executions per sample. */
  readonly iterations: number;
  /** Samples to take. Defaults to 11. */
  readonly reps?: number;
  /** Unmeasured samples that let the JIT settle. Defaults to 2. */
  readonly warmupReps?: number;
}

const DEFAULT_REPS = 11;
const DEFAULT_WARMUP_REPS = 2;

const perOperation = (elapsedNanos: bigint, iterations: number): number =>
  iterations === 0 ? Number.NaN : Number(elapsedNanos) / iterations;

const sampleCount = (options: BenchOptions): number => Math.max(1, options.reps ?? DEFAULT_REPS);
const warmupCount = (options: BenchOptions): number =>
  Math.max(0, options.warmupReps ?? DEFAULT_WARMUP_REPS);

const collect = <A>(
  options: BenchOptions,
  setup: Effect.Effect<A>,
  sample: (input: A) => Effect.Effect<number>,
): Effect.Effect<BenchStats> =>
  Effect.gen(function* () {
    for (let warmup = 0; warmup < warmupCount(options); warmup++) {
      yield* sample(yield* setup);
    }
    const samples: Array<number> = [];
    for (let rep = 0; rep < sampleCount(options); rep++) {
      samples.push(yield* sample(yield* setup));
    }
    return summarize(options.name, options.iterations, samples);
  });

/**
 * Measures a synchronous body in a tight loop.
 *
 * Use this for pure functions (codecs, fingerprints, serializers). Entering
 * the Effect runtime once per sample keeps per-iteration runtime overhead out
 * of the number.
 */
export const measureSync = <A>(
  options: BenchOptions,
  setup: () => A,
  body: (input: A) => void,
): Effect.Effect<BenchStats> =>
  collect(options, Effect.sync(setup), (input) =>
    Effect.gen(function* () {
      const start = yield* Clock.currentTimeNanos;
      for (let index = 0; index < options.iterations; index++) body(input);
      const end = yield* Clock.currentTimeNanos;
      return perOperation(end - start, options.iterations);
    }),
  );

/**
 * Measures an Effect body one execution at a time.
 *
 * Use this for store and target operations, where suspension and the fiber
 * runtime are part of the cost a caller pays.
 */
export const measureEffect = <A>(
  options: BenchOptions,
  setup: Effect.Effect<A>,
  body: (input: A) => Effect.Effect<void>,
): Effect.Effect<BenchStats> =>
  collect(options, setup, (input) =>
    Effect.gen(function* () {
      const start = yield* Clock.currentTimeNanos;
      for (let index = 0; index < options.iterations; index++) yield* body(input);
      const end = yield* Clock.currentTimeNanos;
      return perOperation(end - start, options.iterations);
    }),
  );

/** Logs one markdown table row through Effect's console. */
export const report = (stats: BenchStats): Effect.Effect<void> => Console.log(formatRow(stats));

/** Logs the markdown header once before a suite. */
export const reportHeader: Effect.Effect<void> = Console.log(`${TABLE_HEADER}\n${TABLE_DIVIDER}`);
