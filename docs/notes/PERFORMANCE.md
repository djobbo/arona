# Performance

## How Arona measures now

`packages/bench` (`@arona/bench`, private) holds the repeatable harness and the
suite. A benchmark builds its fixture from one fixed seed, runs a `setup` step
once per sample outside the timed region, then times `iterations` body calls
per sample and reports the distribution.

```sh
ARONA_BENCH=1 vpr --filter @arona/bench test
# the package script adds the verbose reporter
vpr --filter @arona/bench bench
```

Method:

- 11 samples per benchmark after 2 unmeasured warmup samples.
- Each sample starts from fresh fixture state, so a create benchmark does not
  measure a map that grew during the previous sample.
- `p50`/`p95` are nearest-rank percentiles of the per-sample cost, not
  interpolations, and `ops/s` comes from `p50`.
- Pure functions run in a tight loop inside one Effect step; Effect operations
  (store, lease, target) run one call at a time, so suspension is part of the
  measured cost.
- Fixtures are deterministic: one seed, fixed timestamps, fixed tree and store
  sizes.

Everything here is in-process. Network round-trips to Discord and Slack, Resvg
rasterisation, and the Vite dev server are not measured.

## Hardware and conditions

- Apple M3, 8 cores, 16 GB.
- macOS 26.6.1, Node 26.14.0, Effect 4.2.0.
- The machine is a shared dev box; other builds were running during these
  measurements (load average between 30 and 66). Pure micro-rows are fairly
  steady, but allocation-heavy rows (store create, tree build, lease) moved by
  up to an order of magnitude between runs. Use the in-suite `baseline` rows
  and the A/B table below for deltas, not the absolute cells.

## Suite results, one run on 2026-12-11

`baseline` rows run the previous implementation on the identical fixture:

```text
| Benchmark | n | p50 µs | p95 µs | ops/s |
| --- | ---: | ---: | ---: | ---: |
| session store: create | 500 | 4.68 | 29.44 | 213,679 |
| session store: update | 500 | 3.95 | 8.14 | 253,277 |
| session store: get | 2000 | 1.45 | 2.78 | 689,893 |
| session store: listActive walk (1000 sessions, page 50) | 200 | 7.80 | 11.73 | 128,191 |
| session store: listActive baseline (sort each page, 1000 sessions) | 200 | 23.16 | 38.17 | 43,182 |
| session lease: acquire+release (renewal scheduled) | 200 | 15.21 | 44.45 | 65,746 |
| interaction id: encode | 20000 | 0.13 | 0.19 | 7,565,370 |
| interaction id: parse | 20000 | 0.26 | 0.26 | 3,904,788 |
| node tree: build (40 sections) | 100 | 83.72 | 106.40 | 11,944 |
| node tree: walk (40 sections) | 5000 | 22.08 | 48.80 | 45,292 |
| node tree: walk baseline (generator per node, 40 sections) | 5000 | 86.33 | 140.49 | 11,583 |
| node tree: fingerprint (40 sections) | 2000 | 123.43 | 174.86 | 8,102 |
| node tree: fingerprint baseline (sort + per-char FNV, 40 sections) | 500 | 234.46 | 237.96 | 4,265 |
| node tree: textContent (40 sections) | 2000 | 4.60 | 4.73 | 217,213 |
| node tree: textContent baseline (map/join, 40 sections) | 2000 | 14.90 | 15.17 | 67,134 |
| discord: serialize (40 sections) | 200 | 25.79 | 31.13 | 38,775 |
| slack: host commit (40 sections) | 200 | 20.25 | 23.06 | 49,379 |
| message target: queue 10000 (5 sends for 5 bursts) | 10000 | 0.04 | 0.06 | 24,254,654 |
```

A 40-section fixture is 372 nodes. The fingerprint number is per commit over
those nodes; the Discord number is `nodeWire.serializeMessage` over the same
tree, and the Slack number is a `SlackHost.commit()` (ids, routing index,
serialization) over an equivalent Block Kit tree.

## This pass: measured A/B

Each optimisation keeps the previous algorithm in the probe, alternates the two
variants for nine rounds, and takes the median of per-round milliseconds. This
is the same process, so machine load affects both sides equally.

| Change                                               |   Before |    After |     Ratio |
| ---------------------------------------------------- | -------: | -------: | --------: |
| `fingerprintNodes`, 372 nodes                        | 214.2 µs | 116.2 µs | **1.84×** |
| `BotHost.nodes()` (`descendants` walk), 372 nodes    |  54.3 µs |  14.4 µs | **3.78×** |
| `BotNode.textContent()`, 372-node tree               |  41.8 µs |  11.6 µs | **3.60×** |
| `listActive` walk, 20 pages × 50 over 1,000 sessions | 671.1 µs | 172.2 µs | **3.90×** |

What changed, and why it is behaviour-preserving:

- **Fingerprint.** The FNV-1a walk now unrolls two characters per loop step and
  drops `for…of` over arrays; attribute and property names are only sorted when
  there is more than one. The output is byte-identical: a golden value
  (`e04b61ef`) and a property test against the previous walk cover arbitrary
  text and prop values.
- **Tree walk.** `descendants()` uses an explicit stack instead of one generator
  per node, and `textContent()` concatenates in a loop instead of
  `map(...).join("")`. Order and text are unchanged.
- **Session paging.** The memory store caches the ascending session-id list and
  binary-searches the cursor. A resume walk now sorts once instead of once per
  page. `create` invalidates the cache; `sweep` keeps it (removal preserves
  order). The first page after a write still sorts.

## Non-wins and what was left alone

- **Interaction-id codec.** 0.13 µs to encode and 0.26 µs to parse. Replacing
  the regex would save tens of nanoseconds on a path that runs once per press,
  not once per render. Not worth the risk.
- **Store create/update/get.** No algorithm change. The sorted-id cache adds a
  null assignment on create and nothing on update/get.
- **Discord and Slack serialization.** Measured (≈26 µs and ≈20 µs) but not
  changed in this pass. They are smaller than the fingerprint at this tree size
  and a single-pass rewrite is a larger diff than the measured value justifies.
- **Message target coalescing.** 10,000 queued snapshots per burst produce one
  platform send; the queue itself costs 0.04 µs. This confirms the target's
  last-write-wins design rather than exposing a hot spot.
- **End-to-end latency.** Dominated by the platform round-trip and, for
  `Canvas`, Resvg. No claim is made for either.
- **First page cost.** `listActive` still sorts once after a mutation. A store
  that interleaves a create with every page request keeps the old cost; the
  resume walk documented above is the case that improves.

## Earlier measurements (previous pass)

These were measured on Node 26.13.1 and are kept for history, not re-run here.

The in-process session store used to copy the entire `Map` on every write and
scan it on `findByMessage`. It moved to Effect's persistent `HashMap` with a
message-id index. `packages/core/src/session/perf.test.ts` keeps the old
copy-on-write store as a local baseline.

| Operation (N = 10,000) | Copy-on-write `Map` | HashMap + index | Speedup |
| ---------------------- | ------------------: | --------------: | ------: |
| create                 |            9,914 ms |         16.5 ms |   ~600× |
| update                 |           13,549 ms |         24.3 ms |   ~556× |
| find                   |              477 ms |          8.2 ms |    ~58× |

The old implementation was O(n) per write and O(n) per lookup; the current one
is O(log n) per write and O(1) per lookup, which is why the gap grew with the
session count.

The gateway and Slack event buses, the single-walk host commit, and the static
state-machine tables from that pass are unchanged. A local micro-benchmark of
`leaseTransition` (one million `renew` calls) measured about 158 ns/op after
the tables replaced a step-sending adapter that measured about 14.6 µs/op.
