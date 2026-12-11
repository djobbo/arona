# @arona/bench

Repeatable micro-benchmarks for Arona's hot paths.

## Why

A chat host spends its time in a handful of places: the session store, the
interaction-id codec, the node tree fingerprint, and platform serialization.
Each is a pure or in-memory operation, so a regression is invisible until a
large message gets slow. This package pins a fixture (one fixed seed), a shape
(one fixed tree and store size) and a report (p50/p95 plus operations per
second), so a change can be judged before it ships.

It is private: it exists to measure Arona, not to be published.

## Run

```sh
ARONA_BENCH=1 vpr --filter @arona/bench test
# or
vpr --filter @arona/bench bench
```

The suite prints one markdown row per benchmark. Every benchmark is also a
normal test, so the empty run stays in `vpr test` and asserts nothing about
speed.

## Measure one function

```ts
import { measureSync, report } from "@arona/bench";
import { Effect } from "effect";

const suite = Effect.gen(function* () {
  const stats = yield* measureSync(
    { name: "my codec", iterations: 20_000 },
    () => ({ i: 0 }),
    (state) => {
      state.i += 1;
    },
  );
  yield* report(stats);
});
```

`setup` runs once per sample, outside the timed region, so each sample starts
from the same state. `measureEffect` is the same shape for operations that are
already Effects; there, suspension is part of the measured cost because it is
part of what a caller pays.

## Baseline A/B in one process

`src/baselines.ts` keeps the previous implementation for each optimisation the
suite measures, and the suite prints a `baseline` row beside the current one.
Both run on the identical seed and fixture in the same process, so a machine
that is busy affects both sides. Never compare numbers from different machines
or runs; use the ratio.

## What is not measured

Network round-trips to Discord and Slack, Resvg rasterisation, and the Vite
dev server. Those are dominated by I/O or by a native dependency and need a
different harness.
