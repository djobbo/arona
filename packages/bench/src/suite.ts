import {
  encodeInteractionId,
  fingerprintNodes,
  makeBotMessageTarget,
  MemoryStore,
  parseInteractionId,
  withLeaseOn,
} from "@arona/core";
import { DiscordHost, nodeWire } from "@arona/platform-discord";
import { SlackHost } from "@arona/platform-slack";
import { Clock, Console, Effect, Fiber } from "effect";
import { baselineFingerprint, baselineNodes, baselinePage, baselineTextContent } from "./baselines";
import { FIXED_NOW, buildDiscordTree, buildSlackTree, sessionFixture } from "./fixtures";
import { measureEffect, measureSync, report, reportHeader } from "./harness";
import { seededRandom, type SeededRandom } from "./prng";
import { summarize } from "./stats";

/** One seed for every fixture, so repeats compare the same work. */
export const BENCH_SEED = 0x5eed_1234;

const ID_ITERATIONS = 20_000;
const FINGERPRINT_ITERATIONS = 2_000;
const FINGERPRINT_BASELINE_ITERATIONS = 500;
const WALK_ITERATIONS = 5_000;
const TEXT_ITERATIONS = 2_000;
const TREE_ITERATIONS = 100;
const SERIALIZE_ITERATIONS = 200;
const CREATE_ITERATIONS = 500;
const UPDATE_ITERATIONS = 500;
const GET_ITERATIONS = 2_000;
const PAGE_ITERATIONS = 200;
const PRELOADED_SESSIONS = 1_000;
const SECTIONS = 40;
/** Discord accepts at most 40 components and 5 action rows; 40 sections is a walk fixture. */
const SERIALIZE_SECTIONS = 4;
const QUEUED_SNAPSHOTS = 10_000;

const fixedClock = (): number => FIXED_NOW;

const sessionId = (index: number): string => `session-${index.toString().padStart(4, "0")}`;

const preloadedStore = (count: number) =>
  Effect.gen(function* () {
    const store = yield* MemoryStore.make(fixedClock);
    for (let index = 0; index < count; index++) {
      yield* store.create(sessionFixture(sessionId(index)));
    }
    return store;
  }).pipe(Effect.orDie);

const createBench = measureEffect(
  { name: "session store: create", iterations: CREATE_ITERATIONS },
  Effect.gen(function* () {
    const store = yield* MemoryStore.make(fixedClock);
    return { store, counter: { value: 0 } };
  }).pipe(Effect.orDie),
  (input) =>
    Effect.suspend(() => {
      input.counter.value += 1;
      return input.store
        .create(sessionFixture(`created-${input.counter.value}`))
        .pipe(Effect.orDie);
    }),
);

const updateBench = measureEffect(
  { name: "session store: update", iterations: UPDATE_ITERATIONS },
  Effect.gen(function* () {
    const store = yield* preloadedStore(PRELOADED_SESSIONS);
    const ids = Array.from({ length: PRELOADED_SESSIONS }, (_, index) => sessionId(index));
    return { store, ids, versions: ids.map(() => 0), cursor: { value: 0 } };
  }),
  (input) =>
    Effect.suspend(() => {
      const index = input.cursor.value % input.ids.length;
      const id = input.ids[index];
      const version = input.versions[index];
      input.cursor.value += 1;
      if (id === undefined || version === undefined) return Effect.void;
      return input.store
        .update(id, version, (session) => ({ ...session, props: { count: 2 } }))
        .pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              input.versions[index] = version + 1;
            }),
          ),
          Effect.orDie,
          Effect.asVoid,
        );
    }),
);

const getBench = measureEffect(
  { name: "session store: get", iterations: GET_ITERATIONS },
  Effect.gen(function* () {
    const store = yield* preloadedStore(PRELOADED_SESSIONS);
    const ids = Array.from({ length: PRELOADED_SESSIONS }, (_, index) => sessionId(index));
    return { store, ids, cursor: { value: 0 } };
  }),
  (input) =>
    Effect.suspend(() => {
      const index = input.cursor.value % input.ids.length;
      const id = input.ids[index];
      input.cursor.value += 1;
      return id === undefined ? Effect.void : input.store.get(id).pipe(Effect.orDie, Effect.asVoid);
    }),
);

const pageBench = measureEffect(
  {
    name: `session store: listActive walk (${PRELOADED_SESSIONS} sessions, page 50)`,
    iterations: PAGE_ITERATIONS,
  },
  Effect.gen(function* () {
    const store = yield* preloadedStore(PRELOADED_SESSIONS);
    return { store, cursor: { value: undefined as string | undefined } };
  }),
  (input) =>
    Effect.gen(function* () {
      const page = yield* input.store
        .listActive({ limit: 50, cursor: input.cursor.value })
        .pipe(Effect.orDie);
      input.cursor.value = page.cursor;
    }),
);

const leaseBench = measureEffect(
  { name: "session lease: acquire+release (renewal scheduled)", iterations: 200 },
  preloadedStore(1),
  (store) =>
    withLeaseOn(store, {
      sessionId: sessionId(0),
      leaseTtlMs: 5_000,
      use: () => Effect.void,
    }).pipe(Effect.orDie, Effect.asVoid),
);

const encodeBench = measureSync(
  { name: "interaction id: encode", iterations: ID_ITERATIONS },
  () => ({ random: seededRandom(BENCH_SEED), encoded: "" }),
  (input) => {
    input.encoded = encodeInteractionId(
      "0123456789abcdef",
      input.random.int(1_000),
      `a${input.random.int(64)}`,
    );
  },
);

const parseBench = measureSync(
  { name: "interaction id: parse", iterations: ID_ITERATIONS },
  () => {
    const random = seededRandom(BENCH_SEED);
    const ids = Array.from({ length: 256 }, (_, index) =>
      encodeInteractionId("0123456789abcdef", index, `a${random.int(64)}`),
    );
    return { ids, cursor: 0 };
  },
  (input) => {
    const value = input.ids[input.cursor % input.ids.length];
    input.cursor += 1;
    if (value !== undefined) parseInteractionId(value);
  },
);

const treeBench = measureSync(
  { name: `node tree: build (${SECTIONS} sections)`, iterations: TREE_ITERATIONS },
  () => seededRandom(BENCH_SEED),
  (random) => {
    const host = new DiscordHost({ prefix: "bench" });
    buildDiscordTree(host, random, SECTIONS);
  },
);

const discordTree = (): DiscordHost => {
  const host = new DiscordHost({ prefix: "bench" });
  buildDiscordTree(host, seededRandom(BENCH_SEED), SECTIONS);
  return host;
};

const walkBench = measureSync(
  { name: `node tree: walk (${SECTIONS} sections)`, iterations: WALK_ITERATIONS },
  discordTree,
  (host) => {
    host.nodes();
  },
);

const walkBaselineBench = measureSync(
  {
    name: `node tree: walk baseline (generator per node, ${SECTIONS} sections)`,
    iterations: WALK_ITERATIONS,
  },
  discordTree,
  (host) => {
    baselineNodes(host.container);
  },
);

const fingerprintBench = measureSync(
  { name: `node tree: fingerprint (${SECTIONS} sections)`, iterations: FINGERPRINT_ITERATIONS },
  () => discordTree().nodes(),
  (nodes) => {
    fingerprintNodes(nodes);
  },
);

const fingerprintBaselineBench = measureSync(
  {
    name: `node tree: fingerprint baseline (sort + per-char FNV, ${SECTIONS} sections)`,
    iterations: FINGERPRINT_BASELINE_ITERATIONS,
  },
  () => discordTree().nodes(),
  (nodes) => {
    baselineFingerprint(nodes);
  },
);

const discordSerializeTree = (): DiscordHost => {
  const host = new DiscordHost({ prefix: "bench" });
  buildDiscordTree(host, seededRandom(BENCH_SEED), SERIALIZE_SECTIONS);
  return host;
};

const discordSerializeBench = measureSync(
  {
    name: `discord: serialize (${SERIALIZE_SECTIONS} sections)`,
    iterations: SERIALIZE_ITERATIONS,
  },
  discordSerializeTree,
  (host) => {
    nodeWire.serializeMessage(host.container);
  },
);

const slackSerializeBench = measureSync(
  { name: `slack: host commit (${SECTIONS} sections)`, iterations: SERIALIZE_ITERATIONS },
  () => {
    const host = new SlackHost({ prefix: "bench" });
    buildSlackTree(host, seededRandom(BENCH_SEED), SECTIONS);
    return host;
  },
  (host) => {
    host.commit();
  },
);

/**
 * The target keeps only the newest queued snapshot, so a burst of renders
 * becomes one platform edit. The measurement is the enqueue cost; the
 * reported send count is the coalescing result.
 */
const coalescingBench: Effect.Effect<void> = Effect.gen(function* () {
  const samples: Array<number> = [];
  let sends = 0;
  for (let rep = 0; rep < 5; rep++) {
    let repSends = 0;
    const target = makeBotMessageTarget<string, string>({
      platform: "bench",
      send: (snapshot) =>
        Effect.sync(() => {
          repSends += 1;
          return snapshot;
        }),
      fingerprint: (snapshot) => snapshot,
    });
    const fiber = yield* Effect.forkChild(target.run);
    const start = yield* Clock.currentTimeNanos;
    for (let index = 0; index < QUEUED_SNAPSHOTS; index++) {
      target.queue(`snapshot-${index % 16}`);
    }
    const end = yield* Clock.currentTimeNanos;
    yield* target.whenIdle;
    yield* Fiber.interrupt(fiber);
    samples.push(Number(end - start) / QUEUED_SNAPSHOTS);
    sends += repSends;
  }
  yield* report(
    summarize(
      `message target: queue ${QUEUED_SNAPSHOTS} (${sends} sends for 5 bursts)`,
      QUEUED_SNAPSHOTS,
      samples,
    ),
  );
});

const textBench = measureSync(
  { name: `node tree: textContent (${SECTIONS} sections)`, iterations: TEXT_ITERATIONS },
  discordTree,
  (host) => {
    host.container.textContent();
  },
);

const textBaselineBench = measureSync(
  {
    name: `node tree: textContent baseline (map/join, ${SECTIONS} sections)`,
    iterations: TEXT_ITERATIONS,
  },
  discordTree,
  (host) => {
    baselineTextContent(host.container);
  },
);

const pageBaselineBench = measureSync(
  {
    name: `session store: listActive baseline (sort each page, ${PRELOADED_SESSIONS} sessions)`,
    iterations: PAGE_ITERATIONS,
  },
  () => ({
    ids: Array.from({ length: PRELOADED_SESSIONS }, (_, index) => sessionId(index)),
    cursor: { value: undefined as string | undefined },
  }),
  (input) => {
    input.cursor.value = baselinePage(input.ids, input.cursor.value, 50);
  },
);

/** Runs every benchmark in order and prints one markdown table. */
export const runBenchmarks: Effect.Effect<void> = Effect.gen(function* () {
  yield* reportHeader;
  yield* createBench.pipe(Effect.tap(report), Effect.asVoid);
  yield* updateBench.pipe(Effect.tap(report), Effect.asVoid);
  yield* getBench.pipe(Effect.tap(report), Effect.asVoid);
  yield* pageBench.pipe(Effect.tap(report), Effect.asVoid);
  yield* pageBaselineBench.pipe(Effect.tap(report), Effect.asVoid);
  yield* leaseBench.pipe(Effect.tap(report), Effect.asVoid);
  yield* encodeBench.pipe(Effect.tap(report), Effect.asVoid);
  yield* parseBench.pipe(Effect.tap(report), Effect.asVoid);
  yield* treeBench.pipe(Effect.tap(report), Effect.asVoid);
  yield* walkBench.pipe(Effect.tap(report), Effect.asVoid);
  yield* walkBaselineBench.pipe(Effect.tap(report), Effect.asVoid);
  yield* fingerprintBench.pipe(Effect.tap(report), Effect.asVoid);
  yield* fingerprintBaselineBench.pipe(Effect.tap(report), Effect.asVoid);
  yield* textBench.pipe(Effect.tap(report), Effect.asVoid);
  yield* textBaselineBench.pipe(Effect.tap(report), Effect.asVoid);
  yield* discordSerializeBench.pipe(Effect.tap(report), Effect.asVoid);
  yield* slackSerializeBench.pipe(Effect.tap(report), Effect.asVoid);
  yield* coalescingBench;
  yield* Console.log("benchmarks complete");
});

/** Re-exported so a caller can build the same fixtures in an ad-hoc run. */
export { seededRandom, type SeededRandom };
