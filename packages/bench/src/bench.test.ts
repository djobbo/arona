import { describe, it } from "@effect/vitest";
import { runBenchmarks } from "./suite";

/**
 * Benchmarks share the package test task so a change is easy to verify:
 *
 *     ARONA_BENCH=1 vpr --filter @arona/bench test
 *
 * Without `ARONA_BENCH=1` the suite is skipped, so `vpr test` stays fast and
 * the normal gate does not depend on machine speed.
 */
const bench = process.env["ARONA_BENCH"] === "1" ? describe : describe.skip;

bench("arona benchmarks", () => {
  it.live("runs the suite with a fixed seed", () => runBenchmarks, 600_000);
});
