# Performance

## What was measured

The in-process session store was the only path with super-linear behaviour.
Every write copied the entire `Map`, and `findByMessage` scanned it. The store
now uses Effect's persistent `HashMap` (a HAMT with structural sharing) and a
message-id index.

Benchmark: `packages/core/src/session/perf.test.ts`, which keeps the old copy-on-write
`Map` implementation as a baseline in the test file (not in production).

```bash
ARONA_BENCH=1 vpr --filter @arona/core test -- --reporter=verbose
ARONA_BENCH=1 ARONA_BENCH_N=10000 vpr --filter @arona/core test -- --reporter=verbose
```

Environment: Node 26.13.1, macOS 26.6.1, Apple silicon. Medians of 3 runs.

### N = 5,000 sessions

| Operation | Copy-on-write `Map` | HashMap + index |   Speedup |
| --------- | ------------------: | --------------: | --------: |
| create 5k |            2,270 ms |          9.3 ms | **~243×** |
| update 5k |            3,101 ms |         14.5 ms | **~214×** |
| find 5k   |              133 ms |          4.1 ms |  **~33×** |

### N = 10,000 sessions

| Operation  | Copy-on-write `Map` | HashMap + index |  Speedup |
| ---------- | ------------------: | --------------: | -------: |
| create 10k |            9,914 ms |         16.5 ms | **600×** |
| update 10k |           13,549 ms |         24.3 ms | **556×** |
| find 10k   |              477 ms |          8.2 ms |  **58×** |

The old implementation is O(n) per write and O(n) per lookup; the new one is
O(log n) per write and O(1) per lookup. This is why the gap grows with session
count.

## What is not 100× faster

End-to-end message rendering is dominated by network I/O to Discord/Slack and,
for `Canvas`, by Resvg. A bot that sends one message cannot become 100× faster
without changing the platform round-trip. No claim is made for:

- gateway/REST latency,
- Resvg rasterisation,
- JSON serialisation of large trees (the benchmark reports the interaction-id
  codec at ~55 ms for 200k encode+parse pairs, i.e. ~275 ns/op).

The right next step for end-to-end latency is batching/coalescing platform
edits (already done by `BotMessageTarget`) and measuring with the OTLP spans,
not micro-optimising pure functions.

## Other changes with measured or structural impact

- The memory store now updates sessions, the message index and leases in one
  `Ref` transaction, so a read cannot observe a half-updated index.
- A host commit walks the tree once. The same pre-order list feeds interaction
  ids, routing, modal collection and the structural fingerprint, so the target
  can skip a no-op edit without serialising the payload again.
- Gateway and Slack events use a two-lane bus: interactions and user messages
  stay on an unbounded lane, while high-volume state dispatches use a bounded
  sliding lane. A slow subscriber can no longer grow memory without bound.
- The gateway and Worker mount lifecycles are one implementation
  (`render/session.ts`); the Worker entry point still avoids importing Resvg.

## State-machine overhead

The XState `createMachine` declarations are topology only. `deriveMachineTable`
turns them into pure static tables at module initialisation, so a session or
target transition does not run an Effect. The lease guards and next-value
helpers stay in pure functions shared by `leaseTransition` and the model tests,
so the table check and the runtime logic cover the same rules.

A local micro-benchmark of `leaseTransition` (one million `renew` calls) measured
about 158 ns/op after that change. An earlier adapter that called
`Machine.toStep().send` for every transition measured about 14.6 µs/op; it was
removed rather than shipped.
