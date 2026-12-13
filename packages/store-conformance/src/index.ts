/// <reference types="node" />
import {
  MemoryStore,
  SessionConflict,
  SessionLeaseLost,
  type MessageSession,
  type MessageSessionStoreShape,
  type MutationError,
  type SessionAlreadyExists,
  type StrongMessageSessionStore,
  type TimerRecord,
} from "@arona/core";
import { Cause, Data, Effect, Exit, Option, type Scope } from "effect";
import fc from "fast-check";
import { describe, expect, it } from "@effect/vitest";

/**
 * The store conformance kit.
 *
 * Every durable adapter - PostgreSQL, Redis, DynamoDB, Prisma, a new SQL
 * dialect - imports this package and calls {@link describeStoreConformance} in
 * a test file. The kit checks the lifecycle contract, bounded pagination and
 * sweeping, and then runs a differential property test against the in-memory
 * reference store: the adapter must return the same value or the same error
 * for every operation sequence a bot can send. A backend that ships two
 * storage shapes calls {@link describeStoreConformanceAgainst} instead, so
 * each shape gets the shared checks and one differential test compares them
 * all against the same reference.
 *
 * The kit is Effect-native. It never starts a promise or a manual scope; every
 * probe is an `Effect`, and `it.effect` owns the test scope, so an adapter's
 * pool or connection closes even when an assertion fails.
 */

/** A store under test and the hook that clears it between property runs. */
export interface StoreUnderTest<
  E = never,
  S extends MessageSessionStoreShape = StrongMessageSessionStore,
> {
  readonly store: S;
  /**
   * Removes every session. Durable stores need this between property runs; an
   * in-memory store can omit it. When omitted, the differential test reopens
   * the store for each generated sequence instead, so state cannot leak.
   */
  readonly reset?: Effect.Effect<void, E> | undefined;
}

/** How an adapter provides a store to the kit. */
export interface StoreConformanceOptions<E = never> {
  /**
   * Opens the store under test. The kit runs this inside the test scope and
   * closes it after the test. `clock` is injected so the property test can
   * advance time; every store call must read it at call time.
   */
  readonly open: (clock: () => number) => Effect.Effect<StoreUnderTest<E>, E, Scope.Scope>;
  /** Deterministic sequence count for the differential test. Defaults to 60. */
  readonly numRuns?: number | undefined;
  /** fast-check seed for the differential test. Defaults to 42. */
  readonly seed?: number | undefined;
}

/**
 * One store in a multi-candidate suite.
 *
 * A backend that ships two storage shapes (D1 for strong writes, KV for
 * eventual reads) proves both against the same in-memory reference in one
 * suite. A candidate may be an eventual store; the differential always starts
 * from the strongly consistent `MemoryStore`.
 */
export interface StoreConformanceCandidate<E = never> {
  /** Distinguishes this store in test titles and divergence messages. */
  readonly label?: string | undefined;
  readonly open: (
    clock: () => number,
  ) => Effect.Effect<StoreUnderTest<E, MessageSessionStoreShape>, E, Scope.Scope>;
}

/** How an adapter provides several stores to the kit. */
export interface StoreConformanceAgainstOptions<E = never> {
  /**
   * The stores compared in this suite. Every candidate gets its own lifecycle,
   * paging and wall-clock checks; the differential test runs all of them
   * against one `MemoryStore`.
   */
  readonly candidates: ReadonlyArray<StoreConformanceCandidate<E>>;
  /** Deterministic sequence count for the differential test. Defaults to 60. */
  readonly numRuns?: number | undefined;
  /** fast-check seed for the differential test. Defaults to 42. */
  readonly seed?: number | undefined;
}

type Outcome =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly error: string };

const causeLabel = <E>(cause: Cause.Cause<E>): string => {
  const error = Cause.findErrorOption(cause);
  return Option.isSome(error) && error.value instanceof Error ? error.value.name : "Defect";
};

/** Captures a success or a typed failure as a stable, comparable outcome. */
const capture = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<Outcome> =>
  Effect.exit(effect).pipe(
    Effect.map((exit) =>
      Exit.isSuccess(exit)
        ? { ok: true, value: JSON.stringify(exit.value) }
        : { ok: false, error: causeLabel(exit.cause) },
    ),
  );

const fixture = (id: string, now: number, expiresAt?: number): MessageSession => ({
  id,
  version: 0,
  status: "active",
  component: "Counter",
  build: "test",
  props: { message: "hello" },
  state: { "/Counter": { count: 0 } },
  ephemeral: false,
  createdAt: now,
  updatedAt: now,
  ...(expiresAt === undefined ? {} : { expiresAt }),
});

const normSession = (session: MessageSession) => ({
  id: session.id,
  version: session.version,
  status: session.status,
  expiresAt: session.expiresAt ?? null,
  state: session.state ?? null,
  props: session.props ?? null,
  messageId: session.message?.id ?? null,
});

const timerLedger: ReadonlyArray<TimerRecord> = [
  { id: "tick", kind: "every", dueAt: 30_000, intervalMs: 10_000, message: { tag: "Tick" } },
  { id: "close", kind: "after", dueAt: 60_000, message: { tag: "Closed" } },
];

const normOption = (value: Option.Option<MessageSession>) =>
  Option.isNone(value) ? null : normSession(value.value);

interface OpenedStore<E> {
  readonly name: string;
  readonly store: MessageSessionStoreShape;
  readonly reset?: Effect.Effect<void, E> | undefined;
}

type NamedStore = readonly [name: string, store: MessageSessionStoreShape];

/** Opens every candidate in one scope, keeping the order it was declared in. */
const openCandidates = <E>(
  candidates: ReadonlyArray<StoreConformanceCandidate<E>>,
  clock: () => number,
): Effect.Effect<ReadonlyArray<OpenedStore<E>>, E, Scope.Scope> =>
  Effect.forEach(
    candidates,
    (candidate) =>
      candidate.open(clock).pipe(
        Effect.map((underTest) => ({
          name: candidate.label ?? "adapter",
          store: underTest.store,
          reset: underTest.reset,
        })),
      ),
    { concurrency: 1 },
  );

const namedStores = <E>(candidates: ReadonlyArray<OpenedStore<E>>): ReadonlyArray<NamedStore> =>
  candidates.map((candidate) => [candidate.name, candidate.store] as const);

/** Picks the next page size so a walk is not tuned to one full page. */
const rotatingLimit = (limits: ReadonlyArray<number>, page: number): number =>
  limits[page % limits.length] ?? 1;

/** The lifecycle every store must support. */
export const sessionStoreLifecycle = (
  store: MessageSessionStoreShape,
): Effect.Effect<void, MutationError | SessionAlreadyExists> =>
  Effect.gen(function* () {
    const id = "session-1";
    yield* store.create(fixture(id, 1));

    const found = yield* store.get(id);
    expect(Option.getOrUndefined(found)?.props).toEqual({ message: "hello" });

    const updated = yield* store.update(id, 0, (current) => ({
      ...current,
      props: { message: "updated" },
      timers: timerLedger,
    }));
    expect(updated.version).toBe(1);
    expect(updated.timers).toEqual(timerLedger);
    expect(Option.getOrUndefined(yield* store.get(id))?.timers).toEqual(timerLedger);

    const conflict = yield* Effect.exit(
      store.update(id, 0, (current) => ({ ...current, props: { message: "stale" } })),
    );
    expect(Exit.isFailure(conflict)).toBe(true);
    if (Exit.isFailure(conflict)) {
      expect(Option.getOrUndefined(Cause.findErrorOption(conflict.cause))).toBeInstanceOf(
        SessionConflict,
      );
    }

    const withState = yield* store.setState(id, 1, { "/Counter": { count: 1 } });
    expect(withState.version).toBe(1);
    expect(withState.timers).toEqual(timerLedger);

    const attached = yield* store.attachMessage(id, {
      id: "message-1",
      channelId: "channel-1",
    });
    expect(attached.message?.id).toBe("message-1");

    const byMessage = yield* store.findByMessage("message-1");
    expect(Option.getOrUndefined(byMessage)).toBe(id);

    // A second attach reindexes the message pointer: the old id must stop
    // resolving once the record names the new one.
    const reattached = yield* store.attachMessage(id, {
      id: "message-2",
      channelId: "channel-1",
    });
    expect(reattached.message?.id).toBe("message-2");
    expect(Option.isNone(yield* store.findByMessage("message-1"))).toBe(true);
    expect(Option.getOrUndefined(yield* store.findByMessage("message-2"))).toBe(id);

    expect((yield* store.listActive({ limit: 10 })).sessions.length).toBe(1);

    expect(yield* store.acquire(id, "owner-a", 1_000)).toBe(true);
    expect(yield* store.renew(id, "owner-a", 1_000)).toBe(true);

    // The lease guard wins over a stale version. A lease held by another owner
    // must report SessionLeaseLost, not SessionConflict.
    const foreignStale = yield* Effect.exit(
      store.update(id, 0, (current) => ({ ...current, props: { n: 99 } }), "owner-b"),
    );
    expect(Exit.isFailure(foreignStale)).toBe(true);
    if (Exit.isFailure(foreignStale)) {
      expect(Option.getOrUndefined(Cause.findErrorOption(foreignStale.cause))).toBeInstanceOf(
        SessionLeaseLost,
      );
    }
    const foreignCurrent = yield* Effect.exit(
      store.update(id, 1, (current) => ({ ...current, props: { n: 99 } }), "owner-b"),
    );
    expect(Exit.isFailure(foreignCurrent)).toBe(true);
    if (Exit.isFailure(foreignCurrent)) {
      expect(Option.getOrUndefined(Cause.findErrorOption(foreignCurrent.cause))).toBeInstanceOf(
        SessionLeaseLost,
      );
    }
    const leased = yield* store.update(
      id,
      1,
      (current) => ({ ...current, props: { n: 2 } }),
      "owner-a",
    );
    expect(leased.version).toBe(2);

    expect(yield* store.renew(id, "owner-b", 1_000)).toBe(false);
    expect(yield* store.acquire(id, "owner-b", 1_000)).toBe(false);
    yield* store.release(id, "owner-a");
    expect(yield* store.acquire(id, "owner-b", 1_000)).toBe(true);
    yield* store.release(id, "owner-b");

    yield* store.close(id);
    const closed = Option.getOrUndefined(yield* store.get(id));
    expect(closed?.status).toBe("closed");

    // Closing an already-closed record is a no-op, not a second version bump.
    yield* store.close(id);
    expect(Option.getOrUndefined(yield* store.get(id))?.version).toBe(closed?.version);

    expect((yield* store.sweep(1_000, { limit: 10 })).removed).toBe(1);
    expect(Option.isNone(yield* store.get(id))).toBe(true);
  });

/** Cursor pagination and bounded sweeps. */
export const sessionStorePaging = (
  store: MessageSessionStoreShape,
): Effect.Effect<void, MutationError | SessionAlreadyExists> =>
  Effect.gen(function* () {
    for (const id of ["a", "b", "c", "d", "e"]) yield* store.create(fixture(id, 1));

    const first = yield* store.listActive({ limit: 2 });
    expect(first.sessions.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(first.cursor).toBeDefined();

    const second = yield* store.listActive({ limit: 2, cursor: first.cursor });
    expect(second.sessions.map((entry) => entry.id)).toEqual(["c", "d"]);
    expect(second.cursor).toBeDefined();

    const third = yield* store.listActive({ limit: 2, cursor: second.cursor });
    expect(third.sessions.map((entry) => entry.id)).toEqual(["e"]);
    expect(third.cursor).toBeUndefined();

    for (const id of ["a", "b", "c"]) yield* store.close(id);

    // Change the page size on every request: a sweep must remove each closed
    // record exactly once, whatever a page happens to hold.
    const sweepLimits = [1, 3, 2];
    let cursor: string | undefined;
    let removed = 0;
    let sweepPage = 0;
    do {
      const page = yield* store.sweep(1_000, {
        limit: rotatingLimit(sweepLimits, sweepPage),
        ...(cursor === undefined ? {} : { cursor }),
      });
      removed += page.removed;
      cursor = page.cursor;
      sweepPage += 1;
    } while (cursor !== undefined);

    expect(removed).toBe(3);
    expect((yield* store.listActive({ limit: 10 })).sessions.map((entry) => entry.id)).toEqual([
      "d",
      "e",
    ]);

    // A closed record can sit anywhere in the scan. Walking every page with a
    // changing size must still see each active session exactly once.
    for (const id of ["a0", "a1", "a2"]) yield* store.create(fixture(id, 1));
    yield* store.close("a1");

    const listLimits = [3, 1, 2];
    const seen: Array<string> = [];
    let walk: string | undefined;
    let walkPage = 0;
    do {
      const page = yield* store.listActive({
        limit: rotatingLimit(listLimits, walkPage),
        ...(walk === undefined ? {} : { cursor: walk }),
      });
      seen.push(...page.sessions.map((entry) => entry.id));
      walk = page.cursor;
      walkPage += 1;
    } while (walk !== undefined);
    expect(new Set(seen)).toEqual(new Set(["a0", "a2", "d", "e"]));
    expect(seen).toHaveLength(new Set(seen).size);

    yield* store.close("a0");
    yield* store.close("a2");
    yield* store.sweep(1_000, { limit: 10 });
  });

type Op = Data.TaggedEnum<{
  create: { readonly id: string; readonly ttl?: number | undefined };
  get: { readonly id: string };
  update: {
    readonly id: string;
    readonly expected: number;
    readonly n: number;
    readonly leaseOwner?: string | undefined;
  };
  setState: { readonly id: string; readonly expected: number; readonly n: number };
  attach: { readonly id: string; readonly variant: number };
  acquire: { readonly id: string; readonly owner: string; readonly ttl: number };
  renew: { readonly id: string; readonly owner: string; readonly ttl: number };
  acquireOrRenew: { readonly id: string; readonly owner: string; readonly ttl: number };
  release: { readonly id: string; readonly owner: string };
  close: { readonly id: string };
  sweep: {};
  advance: { readonly ms: number };
  listActive: {};
  findByMessage: { readonly messageId: string };
}>;

const Op = Data.taggedEnum<Op>();

const ids = fc.constantFrom("a", "b", "c");
const variants = fc.constantFrom(0, 1);
const owners = fc.constantFrom("alice", "bob");
const ttl = fc.integer({ min: 0, max: 20 });

/** A platform message belongs to one session, so its id names the owner. */
const messageIdOf = (id: string, variant: number): string => `m-${id}-${variant}`;

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc
    .record({
      id: ids,
      ttl: fc.option(fc.integer({ min: -5, max: 30 }), { nil: undefined }),
    })
    .map(Op.create),
  fc.record({ id: ids }).map(Op.get),
  fc
    .record({
      id: ids,
      expected: fc.nat({ max: 6 }),
      n: fc.integer({ min: 0, max: 5 }),
      leaseOwner: fc.option(owners, { nil: undefined }),
    })
    .map(Op.update),
  fc
    .record({ id: ids, expected: fc.nat({ max: 6 }), n: fc.integer({ min: 0, max: 5 }) })
    .map(Op.setState),
  fc.record({ id: ids, variant: variants }).map(Op.attach),
  fc.record({ id: ids, owner: owners, ttl }).map(Op.acquire),
  fc.record({ id: ids, owner: owners, ttl }).map(Op.renew),
  fc.record({ id: ids, owner: owners, ttl }).map(Op.acquireOrRenew),
  fc.record({ id: ids, owner: owners }).map(Op.release),
  fc.record({ id: ids }).map(Op.close),
  fc.constant(Op.sweep()),
  fc.record({ ms: fc.integer({ min: 0, max: 15 }) }).map(Op.advance),
  fc.constant(Op.listActive()),
  fc
    .record({ id: ids, variant: variants })
    .map((op) => Op.findByMessage({ messageId: messageIdOf(op.id, op.variant) })),
);

const sequenceArb: fc.Arbitrary<ReadonlyArray<Op>> = fc
  .integer({ min: 0, max: 50 })
  .chain((length) => fc.array(opArb, { minLength: length, maxLength: length }));

const timedFixture = (id: string, now: number, ttl: number | undefined): MessageSession => ({
  ...fixture(id, now, ttl === undefined ? undefined : now + ttl),
  status: "pending",
  props: { n: 0 },
  state: undefined,
});

const eventOf = (op: Op, now: number, store: MessageSessionStoreShape) =>
  Op.$match(op, {
    create: (op) => store.create(timedFixture(op.id, now, op.ttl)).pipe(Effect.as(null)),
    get: (op) => store.get(op.id).pipe(Effect.map(normOption)),
    update: (op) =>
      store
        .update(
          op.id,
          op.expected,
          (session) => ({ ...session, props: { n: op.n } }),
          op.leaseOwner,
        )
        .pipe(Effect.map(normSession)),
    setState: (op) =>
      store
        .setState(op.id, op.expected, { [`/${op.id}`]: { n: op.n } })
        .pipe(Effect.map(normSession)),
    attach: (op) =>
      Effect.gen(function* () {
        const session = yield* store.attachMessage(op.id, { id: messageIdOf(op.id, op.variant) });
        // Observe both index entries after every attach, so a store that keeps
        // the previous pointer diverges on the very next attach rather than
        // waiting for a lucky later lookup.
        const current = yield* store.findByMessage(messageIdOf(op.id, op.variant));
        const previous = yield* store.findByMessage(messageIdOf(op.id, 1 - op.variant));
        return {
          session: normSession(session),
          current: Option.getOrNull(current),
          previous: Option.getOrNull(previous),
        };
      }),
    acquire: (op) => store.acquire(op.id, op.owner, op.ttl),
    renew: (op) => store.renew(op.id, op.owner, op.ttl),
    acquireOrRenew: (op) =>
      store
        .acquire(op.id, op.owner, op.ttl)
        .pipe(
          Effect.flatMap((acquired) =>
            acquired ? Effect.succeed(true) : store.renew(op.id, op.owner, op.ttl),
          ),
        ),
    release: (op) => store.release(op.id, op.owner).pipe(Effect.as(null)),
    close: (op) => store.close(op.id).pipe(Effect.as(null)),
    sweep: () => store.sweep(now, { limit: 10 }).pipe(Effect.map((page) => page.removed)),
    advance: () => Effect.succeed(null),
    listActive: () =>
      store
        .listActive({ limit: 10 })
        .pipe(
          Effect.map((page) =>
            page.sessions.map(normSession).sort((a, b) => a.id.localeCompare(b.id)),
          ),
        ),
    findByMessage: (op) =>
      store.findByMessage(op.messageId).pipe(Effect.map((found) => Option.getOrNull(found))),
  });

const runSequence = (
  ops: ReadonlyArray<Op>,
  clock: { now: number },
  candidates: ReadonlyArray<NamedStore>,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    clock.now = 1_000;
    const memory = yield* MemoryStore.make(() => clock.now);
    const stores: ReadonlyArray<NamedStore> = [["memory", memory], ...candidates];

    for (const op of ops) {
      const results = yield* Effect.forEach(
        stores,
        ([storeName, candidate]) =>
          capture(eventOf(op, clock.now, candidate)).pipe(
            Effect.map((outcome) => [storeName, outcome] as const),
          ),
        { concurrency: 1 },
      );
      const baseline = results[0]?.[1];
      for (const [storeName, result] of results.slice(1)) {
        expect(
          result,
          `${storeName} diverged on ${JSON.stringify(op)} in sequence ${JSON.stringify(ops)}: memory=${JSON.stringify(baseline)}`,
        ).toEqual(baseline);
      }
      if (Op.$is("advance")(op)) clock.now += op.ms;
    }

    for (const id of ["a", "b", "c"]) {
      const outcomes = yield* Effect.forEach(
        stores,
        ([storeName, candidate]) =>
          capture(candidate.get(id).pipe(Effect.map(normOption))).pipe(
            Effect.map((outcome) => [storeName, outcome] as const),
          ),
        { concurrency: 1 },
      );
      const baseline = outcomes[0]?.[1];
      for (const [storeName, outcome] of outcomes.slice(1)) {
        expect(
          outcome,
          `${storeName} get(${id}) diverged in sequence ${JSON.stringify(ops)}`,
        ).toEqual(baseline);
      }
    }
  });

const differential = <E>(
  options: StoreConformanceAgainstOptions<E>,
  clock: { now: number },
): Effect.Effect<void, E, Scope.Scope> =>
  Effect.gen(function* () {
    const sequences = fc.sample(sequenceArb, {
      numRuns: options.numRuns ?? 60,
      seed: options.seed ?? 42,
    });

    // Every candidate that can reset in place serves the whole property test.
    // Otherwise reopen the whole set for each sequence, which keeps an
    // in-memory store correct without inventing a delete-all operation.
    const first = yield* openCandidates(options.candidates, () => clock.now);
    const resettable = first.every((candidate) => candidate.reset !== undefined);
    if (resettable) {
      for (const ops of sequences) {
        yield* Effect.forEach(first, (candidate) => candidate.reset ?? Effect.void, {
          discard: true,
        });
        yield* runSequence(ops, clock, namedStores(first));
      }
      return;
    }

    const head = sequences[0];
    if (head !== undefined) yield* runSequence(head, clock, namedStores(first));
    for (const ops of sequences.slice(1)) {
      yield* Effect.scoped(
        Effect.gen(function* () {
          const reopened = yield* openCandidates(options.candidates, () => clock.now);
          yield* runSequence(ops, clock, namedStores(reopened));
        }),
      );
    }
  });

const suffixOf = <E>(candidate: StoreConformanceCandidate<E>): string =>
  candidate.label === undefined ? "" : ` on ${candidate.label}`;

/**
 * Registers the conformance suite for several stores under `name`.
 *
 * ```ts
 * describeStoreConformanceAgainst("@arona/store-cloudflare", {
 *   candidates: [
 *     { label: "d1", open: (clock) => openD1(clock) },
 *     { label: "kv", open: (clock) => Effect.succeed({ store: makeKV(new MemoryKV(), clock) }) },
 *   ],
 * });
 * ```
 *
 * Each candidate gets its own lifecycle, paging and wall-clock checks, and one
 * differential test compares every candidate against a single `MemoryStore`.
 */
export const describeStoreConformanceAgainst = <E = never>(
  name: string,
  options: StoreConformanceAgainstOptions<E>,
): void => {
  describe(name, () => {
    for (const candidate of options.candidates) {
      const suffix = suffixOf(candidate);

      it.effect(`runs the session lifecycle${suffix}`, () =>
        Effect.gen(function* () {
          const underTest = yield* candidate.open(() => 1_000);
          yield* sessionStoreLifecycle(underTest.store);
        }),
      );

      it.effect(`pages active sessions and sweeps in bounded batches${suffix}`, () =>
        Effect.gen(function* () {
          const underTest = yield* candidate.open(() => 1_000);
          yield* sessionStorePaging(underTest.store);
        }),
      );

      it.effect(`round-trips wall-clock timestamps${suffix}`, () =>
        Effect.gen(function* () {
          const underTest = yield* candidate.open(() => Date.now());
          const store = underTest.store;
          // Production clocks are epoch milliseconds, not small integers.
          // This keeps the wide-integer driver path covered.
          const now = Date.now();
          yield* store.create(fixture("wall-clock", now));
          const found = yield* store.get("wall-clock");
          expect(Option.getOrUndefined(found)?.createdAt).toBe(now);

          expect(yield* store.acquire("wall-clock", "wall-clock-owner", 60_000)).toBe(true);
          expect(yield* store.renew("wall-clock", "wall-clock-owner", 60_000)).toBe(true);
          yield* store.release("wall-clock", "wall-clock-owner");

          yield* store.close("wall-clock");
          expect((yield* store.sweep(now + 1_000, { limit: 10 })).removed).toBe(1);
        }),
      );
    }

    it.effect("agrees with the in-memory reference for every operation sequence", () =>
      Effect.gen(function* () {
        const clock = { now: 1_000 };
        yield* differential(options, clock);
      }),
    );
  });
};

/**
 * Registers the conformance suite under `name`.
 *
 * ```ts
 * describeStoreConformance("@arona/store-redis", {
 *   open: (clock) =>
 *     RedisStore.open({ url, clock }).pipe(
 *       Effect.map((store) => ({ store, reset: RedisStore.flush })),
 *     ),
 * });
 * ```
 */
export const describeStoreConformance = <E = never>(
  name: string,
  options: StoreConformanceOptions<E>,
): void =>
  describeStoreConformanceAgainst(name, {
    candidates: [{ open: options.open }],
    numRuns: options.numRuns,
    seed: options.seed,
  });
