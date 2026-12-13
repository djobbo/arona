/**
 * `@arona/bench` measures Arona's hot paths with a fixed seed and reports
 * p50/p95 and operations per second.
 *
 * The suite runs through the package test task:
 *
 * ```sh
 * ARONA_BENCH=1 vpr --filter @arona/bench test
 * ```
 *
 * The harness is exported so an optimisation can be A/B tested against a
 * baseline in the same process.
 */
export { measureEffect, measureSync, report, reportHeader, type BenchOptions } from "./harness";
export {
  formatRow,
  percentile,
  summarize,
  TABLE_DIVIDER,
  TABLE_HEADER,
  type BenchStats,
} from "./stats";
export { seededRandom, type SeededRandom } from "./prng";
export { BENCH_SEED, runBenchmarks } from "./suite";
