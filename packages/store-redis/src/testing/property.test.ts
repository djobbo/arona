import { MemoryStore, type MessageSession, type MessageSessionStoreShape } from "@arona/core";
import { Cause, Data, Effect, Exit, Option } from "effect";
import fc from "fast-check";
import { describe, expect, it } from "@effect/vitest";
import { make } from "../index";
import { makeFakeRedis } from "./fake";

/**
 * Differential conformance: the in-memory store and the Redis store must agree
 * on every observable result for the same operation sequence. Expiry is
 * covered separately because Redis adds a TTL around logical expiry.
 */

type Captured =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly errorName: string };

const capture = <A, E>(effect: Effect.Effect<A, E, never>): Effect.Effect<Captured> =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(effect);
    if (Exit.isSuccess(exit)) return { ok: true, value: exit.value };
    const error = Cause.findErrorOption(exit.cause);
    return {
      ok: false,
      errorName: Option.isSome(error) && error.value instanceof Error ? error.value.name : "Defect",
    };
  });

const normSession = (session: MessageSession) => ({
  id: session.id,
  version: session.version,
  status: session.status,
  props: session.props ?? null,
  state: session.state ?? null,
  messageId: session.message?.id ?? null,
});

const normOption = (value: Option.Option<MessageSession>) =>
  Option.isNone(value) ? null : normSession(value.value);

const fixture = (id: string): MessageSession => ({
  id,
  version: 0,
  status: "pending",
  component: "Counter",
  build: "test",
  props: { n: 0 },
  state: undefined,
  ephemeral: false,
  createdAt: 1_000,
  updatedAt: 1_000,
});

type Op = Data.TaggedEnum<{
  create: { readonly id: string };
  get: { readonly id: string };
  update: { readonly id: string; readonly expected: number; readonly n: number };
  setState: { readonly id: string; readonly expected: number; readonly n: number };
  attach: { readonly id: string };
  acquire: { readonly id: string; readonly owner: string; readonly ttl: number };
  renew: { readonly id: string; readonly owner: string; readonly ttl: number };
  release: { readonly id: string; readonly owner: string };
  close: { readonly id: string };
  sweep: {};
  listActive: {};
  findByMessage: { readonly messageId: string };
}>;

const Op = Data.taggedEnum<Op>();

const ids = fc.constantFrom("a", "b", "c");
const owners = fc.constantFrom("alice", "bob");
const ttl = fc.integer({ min: 0, max: 20 });

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ id: ids }).map(Op.create),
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
  fc.record({ id: ids, owner: owners }).map(Op.release),
  fc.record({ id: ids }).map(Op.close),
  fc.constant(Op.sweep()),
  fc.constant(Op.listActive()),
  fc.record({ messageId: fc.constantFrom("m-a", "m-b", "m-c") }).map(Op.findByMessage),
);

const eventOf = (op: Op, store: MessageSessionStoreShape) =>
  Op.$match(op, {
    create: (op) => store.create(fixture(op.id)),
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
    release: (op) => store.release(op.id, op.owner),
    close: (op) => store.close(op.id),
    sweep: () => store.sweep(1_000, { limit: 10 }).pipe(Effect.map((page) => page.removed)),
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

describe("redis store conformance", () => {
  it.live("memory and Redis agree for every operation sequence", () =>
    Effect.gen(function* () {
      for (const ops of fc.sample(fc.array(opArb, { maxLength: 40 }), { numRuns: 120 })) {
        const memory = yield* MemoryStore.make(() => 1_000);
        const client = yield* makeFakeRedis({ clock: () => 1_000 });
        const redis = make(client, { clock: () => 1_000 });
        const stores: ReadonlyArray<[string, MessageSessionStoreShape]> = [
          ["memory", memory],
          ["redis", redis],
        ];

        for (const op of ops) {
          const results: Array<[string, Captured]> = [];
          for (const [name, store] of stores) {
            results.push([name, yield* capture(eventOf(op, store))]);
          }
          const [, baseline] = results[0]!;
          for (const [name, result] of results.slice(1)) {
            expect(
              result,
              `${name} diverged on ${JSON.stringify(op)}: ${JSON.stringify(baseline)}`,
            ).toEqual(baseline);
          }
        }

        for (const id of ["a", "b", "c"]) {
          const results = yield* Effect.forEach(
            stores,
            ([name, store]) =>
              Effect.map(capture(store.get(id)), (result) => [name, result] as const),
            { concurrency: 1 },
          );
          const baseline = results[0]![1];
          for (const [name, result] of results.slice(1)) {
            expect(result, `${name} get(${id}) diverged`).toEqual(baseline);
          }
        }
      }
    }),
  );
});
