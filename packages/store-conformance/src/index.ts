/// <reference types="node" />
import {
  MemoryStore,
  SessionConflict,
  type MessageSession,
  type MessageSessionStoreShape,
  type MutationError,
  type SessionAlreadyExists,
  type StrongMessageSessionStore,
} from "@arona/core";
import { Cause, Data, Effect, Exit, Option, Scope } from "effect";
import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

/**
 * The store conformance kit.
 *
 * Every durable adapter - PostgreSQL, Redis, DynamoDB, Prisma, a new SQL
 * dialect - imports this package and calls {@link describeStoreConformance} in
 * a test file. The kit checks the lifecycle contract, bounded pagination and
 * sweeping, and then runs a differential property test against the in-memory
 * reference store: the adapter must return the same value or the same error
 * for every operation sequence a bot can send.
 */

/** How an adapter provides a store to the kit. */
export interface StoreConformanceOptions<E> {
  /**
   * Opens the store under test. The kit owns the scope and closes it after the
   * test. `clock` is injected so the property test can advance time.
   */
  readonly open: (clock: () => number) => Effect.Effect<StrongMessageSessionStore, E, Scope.Scope>;
  /**
   * Removes every session between property-test runs. Durable stores need
   * this; an in-memory store can omit it.
   */
  readonly reset?: (() => Effect.Effect<void, E>) | undefined;
  /** Property-test runs. Defaults to 80. */
  readonly numRuns?: number | undefined;
}

type Captured =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly errorName: string };

const capture = async <A, E>(effect: Effect.Effect<A, E, never>): Promise<Captured> => {
  const exit = await Effect.runPromiseExit(effect);
  if (Exit.isSuccess(exit)) return { ok: true, value: exit.value };
  const error = Cause.findErrorOption(exit.cause);
  return {
    ok: false,
    errorName: Option.isSome(error) && error.value instanceof Error ? error.value.name : "Defect",
  };
};

const withStore = async <A, E>(
  options: StoreConformanceOptions<E>,
  clock: () => number,
  run: (store: StrongMessageSessionStore) => Promise<A>,
): Promise<A> => {
  const scope = Scope.makeUnsafe();
  try {
    const store = await Effect.runPromise(
      Effect.provideService(options.open(clock), Scope.Scope, scope),
    );
    if (options.reset !== undefined) await Effect.runPromise(options.reset());
    return await run(store);
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
};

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

const normOption = (value: Option.Option<MessageSession>) =>
  Option.isNone(value) ? null : normSession(value.value);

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
    }));
    expect(updated.version).toBe(1);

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

    const attached = yield* store.attachMessage(id, {
      id: "message-1",
      channelId: "channel-1",
    });
    expect(attached.message?.id).toBe("message-1");

    const byMessage = yield* store.findByMessage("message-1");
    expect(Option.getOrUndefined(byMessage)).toBe(id);

    expect((yield* store.listActive({ limit: 10 })).sessions.length).toBe(1);

    expect(yield* store.acquire(id, "owner-a", 1_000)).toBe(true);
    expect(yield* store.renew(id, "owner-a", 1_000)).toBe(true);
    expect(yield* store.renew(id, "owner-b", 1_000)).toBe(false);
    expect(yield* store.acquire(id, "owner-b", 1_000)).toBe(false);
    yield* store.release(id, "owner-a");
    expect(yield* store.acquire(id, "owner-b", 1_000)).toBe(true);
    yield* store.release(id, "owner-b");

    yield* store.close(id);
    expect(Option.getOrUndefined(yield* store.get(id))?.status).toBe("closed");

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

    let cursor: string | undefined;
    let removed = 0;
    do {
      const page = yield* store.sweep(1_000, {
        limit: 2,
        ...(cursor === undefined ? {} : { cursor }),
      });
      removed += page.removed;
      cursor = page.cursor;
    } while (cursor !== undefined);

    expect(removed).toBe(3);
  });

type Op = Data.TaggedEnum<{
  create: { readonly id: string; readonly ttl?: number | undefined };
  get: { readonly id: string };
  update: { readonly id: string; readonly expected: number; readonly n: number };
  setState: { readonly id: string; readonly expected: number; readonly n: number };
  attach: { readonly id: string };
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
const owners = fc.constantFrom("alice", "bob");
const ttl = fc.integer({ min: 0, max: 20 });

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc
    .record({
      id: ids,
      ttl: fc.option(fc.integer({ min: -5, max: 30 }), { nil: undefined }),
    })
    .map(Op.create),
  fc.record({ id: ids }).map(Op.get),
  fc
    .record({ id: ids, expected: fc.nat({ max: 6 }), n: fc.integer({ min: 0, max: 5 }) })
    .map(Op.update),
  fc
    .record({ id: ids, expected: fc.nat({ max: 6 }), n: fc.integer({ min: 0, max: 5 }) })
    .map(Op.setState),
  fc.record({ id: ids }).map(Op.attach),
  fc.record({ id: ids, owner: owners, ttl }).map(Op.acquire),
  fc.record({ id: ids, owner: owners, ttl }).map(Op.renew),
  fc.record({ id: ids, owner: owners, ttl }).map(Op.acquireOrRenew),
  fc.record({ id: ids, owner: owners }).map(Op.release),
  fc.record({ id: ids }).map(Op.close),
  fc.constant(Op.sweep()),
  fc.record({ ms: fc.integer({ min: 0, max: 15 }) }).map(Op.advance),
  fc.constant(Op.listActive()),
  fc.record({ messageId: fc.constantFrom("m-a", "m-b", "m-c") }).map(Op.findByMessage),
);

const timedFixture = (id: string, now: number, ttl: number | undefined): MessageSession => ({
  ...fixture(id, now, ttl === undefined ? undefined : now + ttl),
  status: "pending",
  props: { n: 0 },
  state: undefined,
});

const eventOf = (op: Op, now: number, store: MessageSessionStoreShape) =>
  Op.$match(op, {
    create: (op) => store.create(timedFixture(op.id, now, op.ttl)),
    get: (op) => store.get(op.id).pipe(Effect.map(normOption)),
    update: (op) =>
      store
        .update(op.id, op.expected, (session) => ({ ...session, props: { n: op.n } }))
        .pipe(Effect.map(normSession)),
    setState: (op) =>
      store
        .setState(op.id, op.expected, { [`/${op.id}`]: { n: op.n } })
        .pipe(Effect.map(normSession)),
    attach: (op) => store.attachMessage(op.id, { id: `m-${op.id}` }).pipe(Effect.map(normSession)),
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
    release: (op) => store.release(op.id, op.owner),
    close: (op) => store.close(op.id),
    sweep: () => store.sweep(now, { limit: 10 }).pipe(Effect.map((page) => page.removed)),
    advance: () => Effect.void,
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

/**
 * Registers the conformance suite under `name`.
 *
 * ```ts
 * describeStoreConformance("@arona/store-redis", {
 *   open: (clock) => RedisStore.open({ url, clock }),
 *   reset: () => RedisStore.flush(),
 * });
 * ```
 */
export const describeStoreConformance = <E>(
  name: string,
  options: StoreConformanceOptions<E>,
): void => {
  describe(name, () => {
    it("runs the session lifecycle", async () => {
      await withStore(
        options,
        () => 1_000,
        (store) => Effect.runPromise(sessionStoreLifecycle(store)),
      );
    });

    it("pages active sessions and sweeps in bounded batches", async () => {
      await withStore(
        options,
        () => 1_000,
        (store) => Effect.runPromise(sessionStorePaging(store)),
      );
    });

    it("round-trips wall-clock timestamps", async () => {
      await withStore(options, Date.now, (store) =>
        Effect.runPromise(
          Effect.gen(function* () {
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
        ),
      );
    });

    it("agrees with the in-memory reference for every operation sequence", async () => {
      const clock = { now: 1_000 };
      await withStore(
        options,
        () => clock.now,
        async (store) => {
          await fc.assert(
            fc.asyncProperty(fc.array(opArb, { maxLength: 50 }), async (ops) => {
              if (options.reset !== undefined) {
                await Effect.runPromise(options.reset());
              }
              const memory = await Effect.runPromise(MemoryStore.make(() => clock.now));
              const stores: ReadonlyArray<[string, MessageSessionStoreShape]> = [
                ["memory", memory],
                ["adapter", store],
              ];

              for (const op of ops) {
                const results: Array<[string, Captured]> = [];
                for (const [storeName, candidate] of stores) {
                  results.push([storeName, await capture(eventOf(op, clock.now, candidate))]);
                }
                const [, baseline] = results[0]!;
                for (const [storeName, result] of results.slice(1)) {
                  expect(
                    result,
                    `${storeName} diverged on ${JSON.stringify(op)}: ${JSON.stringify(baseline)}`,
                  ).toEqual(baseline);
                }
                if (Op.$is("advance")(op)) clock.now += op.ms;
              }

              for (const id of ["a", "b", "c"]) {
                const results = await Promise.all(
                  stores.map(
                    async ([storeName, candidate]) =>
                      [storeName, await capture(candidate.get(id))] as const,
                  ),
                );
                const baseline = results[0]![1];
                for (const [storeName, result] of results.slice(1)) {
                  expect(result, `${storeName} get(${id}) diverged`).toEqual(baseline);
                }
              }
            }),
            { numRuns: options.numRuns ?? 80, endOnFailure: true },
          );
        },
      );
    });
  });
};
