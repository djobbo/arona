/// <reference types="node" />
import { makeMemoryStore, type MessageSession, type MessageSessionStoreShape } from "@arona/core";
import { Cause, Data, Effect, Exit, Option, Scope } from "effect";
import type { SqlClient } from "effect/sql";
import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { d1SessionStore, migrateD1, openD1 } from "../d1";
import { kvSessionStore } from "../kv";
import { MemoryKV, SqliteD1 } from "./fakes";

/**
 * Differential conformance: the memory, D1 and KV stores must agree on every
 * observable result for the same operation sequence. This is how backend
 * drift (for example a closed-session guard missing from one store) becomes a
 * shrinking property-test counterexample instead of a production race.
 */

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

const withD1 = async <A>(
  db: SqliteD1,
  run: (client: SqlClient.SqlClient) => Promise<A>,
): Promise<A> => {
  const scope = Scope.makeUnsafe();
  const client = await Effect.runPromise(Effect.provideService(openD1(db), Scope.Scope, scope));
  try {
    return await run(client);
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
};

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

const fixture = (id: string, now: number, expiresAt?: number): MessageSession => ({
  id,
  version: 0,
  status: "pending",
  component: "Counter",
  build: "test",
  props: { n: 0 },
  state: undefined,
  ephemeral: false,
  createdAt: now,
  updatedAt: now,
  ...(expiresAt === undefined ? {} : { expiresAt }),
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

const eventOf = (op: Op, now: number, store: MessageSessionStoreShape) =>
  Op.$match(op, {
    create: (op) =>
      store.create(fixture(op.id, now, op.ttl === undefined ? undefined : now + op.ttl)),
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

describe("cloudflare store conformance", () => {
  it("memory, D1 and KV agree for every operation sequence", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { maxLength: 50 }), async (ops) => {
        const clock = { now: 1_000 };
        const memoryStore = await Effect.runPromise(makeMemoryStore(() => clock.now));

        const kv = kvSessionStore(new MemoryKV(), () => clock.now);

        await withD1(new SqliteD1(), async (client) => {
          await Effect.runPromise(migrateD1(client));
          const d1 = d1SessionStore(client, () => clock.now);

          const stores: ReadonlyArray<[string, MessageSessionStoreShape]> = [
            ["memory", memoryStore],
            ["d1", d1],
            ["kv", kv],
          ];

          for (const op of ops) {
            const results: Array<[string, Captured]> = [];
            for (const [name, store] of stores) {
              results.push([name, await capture(eventOf(op, clock.now, store))]);
            }
            const [, baseline] = results[0]!;
            for (const [name, result] of results.slice(1)) {
              expect(
                result,
                `${name} diverged on ${JSON.stringify(op)}: ${JSON.stringify(baseline)}`,
              ).toEqual(baseline);
            }
            if (Op.$is("advance")(op)) clock.now += op.ms;
          }

          // A final full read catches state that diverged without being observed
          // by the operation that caused it.
          for (const id of ["a", "b", "c"]) {
            const results = await Promise.all(
              stores.map(async ([name, store]) => [name, await capture(store.get(id))] as const),
            );
            const baseline = results[0]![1];
            for (const [name, result] of results.slice(1)) {
              expect(result, `${name} get(${id}) diverged`).toEqual(baseline);
            }
          }
        });
      }),
      { numRuns: 120, endOnFailure: true },
    );
  });
});
