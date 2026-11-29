/// <reference types="node" />
import { makeMemoryStore, type MessageSession, type MessageSessionStoreShape } from "@arona/core";
import { Cause, Effect, Exit, Option } from "effect";
import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { d1SessionStore, migrateD1 } from "./d1";
import { kvSessionStore } from "./kv";
import { MemoryKV, SqliteD1 } from "./store-fakes";

/**
 * Differential conformance: the memory, D1 and KV stores must agree on every
 * observable result for the same operation sequence. This is how backend
 * drift (for example a closed-session guard missing from one store) becomes a
 * shrinking property-test counterexample instead of a production race.
 */

type Captured =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly tag: string };

const capture = async <A, E>(effect: Effect.Effect<A, E, never>): Promise<Captured> => {
  const exit = await Effect.runPromiseExit(effect);
  if (Exit.isSuccess(exit)) return { ok: true, value: exit.value };
  const error = Cause.findErrorOption(exit.cause);
  return {
    ok: false,
    tag: Option.isSome(error) ? String((error.value as { _tag: string })._tag) : "Defect",
  };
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

type Op =
  | { readonly k: "create"; readonly id: string; readonly ttl?: number | undefined }
  | { readonly k: "get"; readonly id: string }
  | { readonly k: "update"; readonly id: string; readonly expected: number; readonly n: number }
  | { readonly k: "setState"; readonly id: string; readonly expected: number; readonly n: number }
  | { readonly k: "attach"; readonly id: string }
  | { readonly k: "acquire"; readonly id: string; readonly owner: string; readonly ttl: number }
  | { readonly k: "renew"; readonly id: string; readonly owner: string; readonly ttl: number }
  | {
      readonly k: "acquireOrRenew";
      readonly id: string;
      readonly owner: string;
      readonly ttl: number;
    }
  | { readonly k: "release"; readonly id: string; readonly owner: string }
  | { readonly k: "close"; readonly id: string }
  | { readonly k: "sweep" }
  | { readonly k: "advance"; readonly ms: number }
  | { readonly k: "listActive" }
  | { readonly k: "findByMessage"; readonly messageId: string };

const ids = fc.constantFrom("a", "b", "c");
const owners = fc.constantFrom("alice", "bob");
const ttl = fc.integer({ min: 0, max: 20 });

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({
    k: fc.constant("create" as const),
    id: ids,
    ttl: fc.option(fc.integer({ min: -5, max: 30 }), { nil: undefined }),
  }),
  fc.record({ k: fc.constant("get" as const), id: ids }),
  fc.record({
    k: fc.constant("update" as const),
    id: ids,
    expected: fc.nat({ max: 6 }),
    n: fc.integer({ min: 0, max: 5 }),
  }),
  fc.record({
    k: fc.constant("setState" as const),
    id: ids,
    expected: fc.nat({ max: 6 }),
    n: fc.integer({ min: 0, max: 5 }),
  }),
  fc.record({ k: fc.constant("attach" as const), id: ids }),
  fc.record({ k: fc.constant("acquire" as const), id: ids, owner: owners, ttl }),
  fc.record({ k: fc.constant("renew" as const), id: ids, owner: owners, ttl }),
  fc.record({ k: fc.constant("acquireOrRenew" as const), id: ids, owner: owners, ttl }),
  fc.record({ k: fc.constant("release" as const), id: ids, owner: owners }),
  fc.record({ k: fc.constant("close" as const), id: ids }),
  fc.constant({ k: "sweep" as const }),
  fc.record({ k: fc.constant("advance" as const), ms: fc.integer({ min: 0, max: 15 }) }),
  fc.constant({ k: "listActive" as const }),
  fc.record({
    k: fc.constant("findByMessage" as const),
    messageId: fc.constantFrom("m-a", "m-b", "m-c"),
  }),
);

const eventOf = (
  op: Op,
  now: number,
  store: MessageSessionStoreShape,
): Effect.Effect<unknown, unknown, never> => {
  switch (op.k) {
    case "create":
      return store.create(fixture(op.id, now, op.ttl === undefined ? undefined : now + op.ttl));
    case "get":
      return store.get(op.id).pipe(Effect.map(normOption));
    case "update":
      return store
        .update(op.id, op.expected, (session) => ({ ...session, props: { n: op.n } }))
        .pipe(Effect.map(normSession));
    case "setState":
      return store
        .setState(op.id, op.expected, { [`/${op.id}`]: { n: op.n } })
        .pipe(Effect.map(normSession));
    case "attach":
      return store.attachMessage(op.id, { id: `m-${op.id}` }).pipe(Effect.map(normSession));
    case "acquire":
      return store.acquire(op.id, op.owner, op.ttl);
    case "renew":
      return store.renew(op.id, op.owner, op.ttl);
    case "acquireOrRenew":
      return store
        .acquire(op.id, op.owner, op.ttl)
        .pipe(
          Effect.flatMap((acquired) =>
            acquired ? Effect.succeed(true) : store.renew(op.id, op.owner, op.ttl),
          ),
        );
    case "release":
      return store.release(op.id, op.owner);
    case "close":
      return store.close(op.id);
    case "sweep":
      return store.sweep(now);
    case "advance":
      return Effect.void;
    case "listActive":
      return store.listActive.pipe(
        Effect.map((sessions) =>
          sessions.map(normSession).sort((a, b) => a.id.localeCompare(b.id)),
        ),
      );
    case "findByMessage":
      return store.findByMessage(op.messageId).pipe(Effect.map((found) => Option.getOrNull(found)));
  }
};

describe("cloudflare store conformance", () => {
  it("memory, D1 and KV agree for every operation sequence", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { maxLength: 50 }), async (ops) => {
        const clock = { now: 1_000 };
        const memoryStore = await Effect.runPromise(makeMemoryStore(() => clock.now));

        const db = new SqliteD1();
        await Effect.runPromise(migrateD1(db));
        const d1 = d1SessionStore(db, () => clock.now);
        const kv = kvSessionStore(new MemoryKV(), () => clock.now);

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
          if (op.k === "advance") clock.now += op.ms;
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
      }),
      { numRuns: 120, endOnFailure: true },
    );
  });
});
