/** One benchmark's measured distribution, in nanoseconds per operation. */
export interface BenchStats {
  readonly name: string;
  /** Body executions per sample. */
  readonly iterations: number;
  /** How many samples were taken. */
  readonly reps: number;
  readonly p50Nanos: number;
  readonly p95Nanos: number;
  readonly opsPerSecond: number;
}

/**
 * The nearest-rank percentile of a sample.
 *
 * `fraction` is in `(0, 1]`. The result is one of the measured samples, not an
 * interpolation, so it stays comparable with a single-run observation.
 */
export const percentile = (samples: ReadonlyArray<number>, fraction: number): number => {
  if (samples.length === 0) return Number.NaN;
  const sorted = [...samples].sort((left, right) => left - right);
  const rank = Math.ceil(fraction * sorted.length) - 1;
  const index = Math.min(Math.max(rank, 0), sorted.length - 1);
  return sorted[index] ?? Number.NaN;
};

/** Builds the reported stats from per-operation nanosecond samples. */
export const summarize = (
  name: string,
  iterations: number,
  samples: ReadonlyArray<number>,
): BenchStats => {
  const p50Nanos = percentile(samples, 0.5);
  const p95Nanos = percentile(samples, 0.95);
  return {
    name,
    iterations,
    reps: samples.length,
    p50Nanos,
    p95Nanos,
    opsPerSecond: p50Nanos > 0 ? 1_000_000_000 / p50Nanos : 0,
  };
};

const micros = (nanos: number): string => (nanos / 1_000).toFixed(2);

/** One markdown table row, in microseconds and operations per second. */
export const formatRow = (stats: BenchStats): string =>
  `| ${stats.name} | ${stats.iterations} | ${micros(stats.p50Nanos)} | ${micros(stats.p95Nanos)} | ${Math.round(stats.opsPerSecond).toLocaleString("en-US")} |`;

/** The markdown table header that matches {@link formatRow}. */
export const TABLE_HEADER = "| Benchmark | n | p50 µs | p95 µs | ops/s |";
export const TABLE_DIVIDER = "| --- | ---: | ---: | ---: | ---: |";
