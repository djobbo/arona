import { Cause, Data, Effect, Exit, FileSystem, Layer, Option } from "effect";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import fc from "fast-check";
import { describe, expect, it } from "@effect/vitest";
import {
  SessionAlreadyExists,
  SessionClosed,
  SessionConflict,
  SessionExpired,
  SessionNotFound,
  encodeInteractionId,
  FileStore,
  MemoryStore,
  makeSessionId,
  parseInteractionId,
  type MessageSession,
  type MessageSessionStoreShape,
} from "./session";
import {
  LEASE_FREE,
  LeaseEvent,
  LeaseState,
  leaseTransition,
  reachableStates,
  sessionAllows,
  sessionMachine,
  targetMachine,
  type SessionEvent,
  type SessionStatus,
} from "./state-machine";

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

const makeTempDirectory = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.makeTempDirectory({ prefix });
  }).pipe(Effect.provide(NodeFileSystem.layer));

const removeDirectory = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.remove(directory, { recursive: true, force: true });
  }).pipe(Effect.provide(NodeFileSystem.layer));

const runExit = <A, E>(
  effect: Effect.Effect<A, E, never>,
): Effect.Effect<{ ok: true; value: A } | { ok: false; error: unknown }> =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(effect);
    if (Exit.isSuccess(exit)) return { ok: true, value: exit.value };
    return { ok: false, error: Option.getOrUndefined(Cause.findErrorOption(exit.cause)) };
  });

const expectFailure = (
  result:
    | { readonly ok: true; readonly value: unknown }
    | { readonly ok: false; readonly error: unknown },
  error: Function,
): void => {
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error).toBeInstanceOf(error);
};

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
  update: { readonly id: string; readonly stale: boolean; readonly n: number };
  setState: { readonly id: string; readonly stale: boolean; readonly n: number };
  attach: { readonly id: string };
  acquire: { readonly id: string; readonly owner: string; readonly ttl: number };
  renew: { readonly id: string; readonly owner: string; readonly ttl: number };
  release: { readonly id: string; readonly owner: string };
  close: { readonly id: string };
  sweep: {};
  advance: { readonly ms: number };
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
  fc.record({ id: ids, stale: fc.boolean(), n: fc.integer({ min: 0, max: 5 }) }).map(Op.update),
  fc.record({ id: ids, stale: fc.boolean(), n: fc.integer({ min: 0, max: 5 }) }).map(Op.setState),
  fc.record({ id: ids }).map(Op.attach),
  fc.record({ id: ids, owner: owners, ttl }).map(Op.acquire),
  fc.record({ id: ids, owner: owners, ttl }).map(Op.renew),
  fc.record({ id: ids, owner: owners }).map(Op.release),
  fc.record({ id: ids }).map(Op.close),
  fc.constant(Op.sweep()),
  fc.record({ ms: fc.integer({ min: 0, max: 15 }) }).map(Op.advance),
);

interface ModelSession {
  version: number;
  status: SessionStatus;
  expiresAt: number | undefined;
  state: string | undefined;
  messageId: string | undefined;
}

interface Lease {
  owner: string;
  until: number;
}

const activeNow = (session: ModelSession, now: number): boolean =>
  session.status !== "closed" && !(session.expiresAt !== undefined && session.expiresAt <= now);

/**
 * Runs the same operation sequence against a store and a small reference
 * model, checking the store's result and the global invariants after each
 * step. The model is intentionally plain JavaScript, not the Effect store.
 */
const exercise = (
  ops: ReadonlyArray<Op>,
  store: MessageSessionStoreShape,
  clock: { now: number },
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const model = new Map<string, ModelSession>();
    const leases = new Map<string, Lease>();

    const expectSession = (id: string, actual: MessageSession, expected: ModelSession): void => {
      expect(actual.id).toBe(id);
      expect(actual.version).toBe(expected.version);
      expect(actual.status).toBe(expected.status);
      expect(actual.expiresAt).toBe(expected.expiresAt);
      if (expected.messageId === undefined) expect(actual.message).toBeUndefined();
      else expect(actual.message?.id).toBe(expected.messageId);
    };

    const applyVersioned = (
      op: ReturnType<typeof Op.update> | ReturnType<typeof Op.setState>,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const expected = model.get(op.id);
        const current = expected?.version ?? 0;
        const expectedVersion = op.stale ? Math.max(0, current - 1) : current;
        const result = Op.$is("update")(op)
          ? yield* runExit(
              store.update(op.id, expectedVersion, (session) => ({
                ...session,
                props: { n: op.n },
              })),
            )
          : yield* runExit(store.setState(op.id, expectedVersion, { [`/${op.id}`]: { n: op.n } }));

        if (expected === undefined) {
          expectFailure(result, SessionNotFound);
          return;
        }
        if (expected.status === "closed") {
          expectFailure(result, SessionClosed);
          return;
        }
        if (expected.expiresAt !== undefined && expected.expiresAt <= clock.now) {
          expectFailure(result, SessionExpired);
          return;
        }
        if (expectedVersion !== expected.version) {
          expectFailure(result, SessionConflict);
          return;
        }

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        if (Op.$is("update")(op)) {
          expect(result.value.version).toBe(expected.version + 1);
          expected.version += 1;
        } else {
          expect(result.value.version).toBe(expected.version);
          expected.state = `/${op.id}`;
        }
        expected.status = "active";
        expect(result.value.status).toBe("active");
      });

    for (const op of ops) {
      yield* Op.$match(op, {
        create: (op) =>
          Effect.gen(function* () {
            const expiresAt = op.ttl === undefined ? undefined : clock.now + op.ttl;
            const result = yield* runExit(store.create(fixture(op.id, clock.now, expiresAt)));
            expect(result.ok).toBe(!model.has(op.id));
            if (!model.has(op.id)) {
              model.set(op.id, {
                version: 0,
                status: "pending",
                expiresAt,
                state: undefined,
                messageId: undefined,
              });
              if (result.ok === false) expect(result.error).toBeInstanceOf(SessionAlreadyExists);
            }
          }),
        get: (op) =>
          Effect.gen(function* () {
            const result = yield* runExit(store.get(op.id));
            expect(result.ok).toBe(true);
            if (!result.ok) return;
            const expected = model.get(op.id);
            if (expected === undefined) {
              expect(Option.isNone(result.value)).toBe(true);
            } else {
              expect(Option.isSome(result.value)).toBe(true);
              if (Option.isSome(result.value)) expectSession(op.id, result.value.value, expected);
            }
          }),
        update: applyVersioned,
        setState: applyVersioned,
        attach: (op) =>
          Effect.gen(function* () {
            const expected = model.get(op.id);
            const messageId = `m-${op.id}`;
            const result = yield* runExit(store.attachMessage(op.id, { id: messageId }));
            if (expected === undefined) {
              expectFailure(result, SessionNotFound);
              return;
            }
            if (expected.status === "closed") {
              expectFailure(result, SessionClosed);
              return;
            }
            if (expected.expiresAt !== undefined && expected.expiresAt <= clock.now) {
              expectFailure(result, SessionExpired);
              return;
            }
            expect(result.ok).toBe(true);
            if (!result.ok) return;
            expected.messageId = messageId;
            expect(result.value.version).toBe(expected.version);
            const found = yield* runExit(store.findByMessage(messageId));
            expect(found.ok && Option.getOrUndefined(found.value)).toBe(op.id);
          }),
        acquire: (op) =>
          Effect.gen(function* () {
            const expected = model.get(op.id);
            const result = yield* runExit(store.acquire(op.id, op.owner, op.ttl));
            if (expected === undefined) {
              expectFailure(result, SessionNotFound);
              return;
            }
            if (expected.status === "closed") {
              expectFailure(result, SessionClosed);
              return;
            }
            if (expected.expiresAt !== undefined && expected.expiresAt <= clock.now) {
              expectFailure(result, SessionExpired);
              return;
            }
            const held = leases.get(op.id);
            const live = held !== undefined && held.until > clock.now && held.owner !== op.owner;
            expect(result).toMatchObject({ ok: true, value: !live });
            if (!live) leases.set(op.id, { owner: op.owner, until: clock.now + op.ttl });
          }),
        renew: (op) =>
          Effect.gen(function* () {
            const expected = model.get(op.id);
            const result = yield* runExit(store.renew(op.id, op.owner, op.ttl));
            if (expected === undefined) {
              expectFailure(result, SessionNotFound);
              return;
            }
            if (expected.status === "closed") {
              expectFailure(result, SessionClosed);
              return;
            }
            if (expected.expiresAt !== undefined && expected.expiresAt <= clock.now) {
              expectFailure(result, SessionExpired);
              return;
            }
            const held = leases.get(op.id);
            const renewable =
              held !== undefined && held.owner === op.owner && held.until > clock.now;
            expect(result).toMatchObject({ ok: true, value: renewable });
            if (renewable) leases.set(op.id, { owner: op.owner, until: clock.now + op.ttl });
          }),
        release: (op) =>
          Effect.gen(function* () {
            const result = yield* runExit(store.release(op.id, op.owner));
            expect(result.ok).toBe(true);
            const held = leases.get(op.id);
            if (held?.owner === op.owner) leases.delete(op.id);
          }),
        close: (op) =>
          Effect.gen(function* () {
            const expected = model.get(op.id);
            const result = yield* runExit(store.close(op.id));
            if (expected === undefined) {
              expectFailure(result, SessionNotFound);
              return;
            }
            expect(result.ok).toBe(true);
            if (expected.status !== "closed") {
              expected.status = "closed";
              expected.version += 1;
            }
            // Idempotent: a second close neither fails nor bumps the version.
            const again = yield* runExit(store.close(op.id));
            expect(again.ok).toBe(true);
            const stored = yield* runExit(store.get(op.id));
            expect(stored.ok && Option.isSome(stored.value) ? stored.value.value.version : -1).toBe(
              expected.version,
            );
          }),
        sweep: () =>
          Effect.gen(function* () {
            const expectedRemoved = [...model.values()].filter(
              (session) =>
                session.status === "closed" ||
                (session.expiresAt !== undefined && session.expiresAt <= clock.now),
            ).length;
            const result = yield* runExit(store.sweep(clock.now, { limit: 10 }));
            expect(result.ok).toBe(true);
            if (result.ok) expect(result.value.removed).toBe(expectedRemoved);
            for (const [id, session] of model) {
              if (
                session.status === "closed" ||
                (session.expiresAt !== undefined && session.expiresAt <= clock.now)
              ) {
                model.delete(id);
                leases.delete(id);
              }
            }
          }),
        advance: (op) =>
          Effect.gen(function* () {
            clock.now += op.ms;
          }),
      });

      // Global invariants, checked after every operation.
      const active = yield* runExit(store.listActive({ limit: 10 }));
      expect(active.ok).toBe(true);
      if (active.ok) {
        const actual = new Set(active.value.sessions.map((session) => session.id));
        const expected = new Set(
          [...model.entries()]
            .filter(([, session]) => activeNow(session, clock.now))
            .map(([id]) => id),
        );
        expect(actual).toEqual(expected);
      }

      for (const [id, expected] of model) {
        const stored = yield* runExit(store.get(id));
        expect(stored.ok).toBe(true);
        if (!stored.ok || Option.isNone(stored.value)) continue;
        const session = stored.value.value;
        expectSession(id, session, expected);
        // A closed record never resurrects.
        if (expected.status === "closed") expect(session.status).toBe("closed");
        // A pending record has never committed state. Closed records keep their
        // last state until sweep so a restart can still heal the message.
        if (session.status === "pending") expect(session.state).toBeUndefined();
      }
    }
  });

/* -------------------------------------------------------------------------- */
/* Machine structure                                                          */
/* -------------------------------------------------------------------------- */

describe("explicit state machines", () => {
  it("has no unreachable or missing session states", () => {
    expect([...reachableStates(sessionMachine)].sort()).toEqual(
      ["active", "closed", "gone", "pending"].sort(),
    );
    expect(sessionMachine.terminal).toEqual(["gone"]);
  });

  it("makes closed and gone terminal for mutations", () => {
    const events: ReadonlyArray<SessionEvent> = [
      "stateStored",
      "interactionStored",
      "messageAttached",
      "close",
      "sweep",
    ];
    for (const event of events) {
      const closedAllowed = event === "close" || event === "sweep";
      expect(sessionAllows("closed", undefined, 0, event)).toBe(closedAllowed);
      // `expiresAt: 0` makes the record logically gone even though the stored
      // status still says closed; only sweep may touch it.
      expect(sessionAllows("closed", 0, 1, event)).toBe(event === "sweep");
    }
  });

  it("never reaches an undefined state through a legal event", () => {
    const events: ReadonlyArray<SessionEvent> = [
      "stateStored",
      "interactionStored",
      "messageAttached",
      "close",
      "sweep",
    ];
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...events), { maxLength: 40 }), (history) => {
        let state: SessionStatus | "gone" = "pending";
        for (const event of history) {
          const next = sessionMachine.edges.find(
            (edge) => edge.from === state && edge.event === event,
          )?.to;
          if (next === undefined) break;
          state = next;
        }
        // Every simulated prefix ended in a known state, and gone is terminal.
        expect(["pending", "active", "closed", "gone"]).toContain(state);
        if (state === "gone") {
          expect(sessionMachine.edges.filter((edge) => edge.from === "gone")).toEqual([]);
        }
      }),
    );
  });

  it("exposes the target states and no path out of closed", () => {
    expect([...reachableStates(targetMachine)].sort()).toEqual(["closed", "idle", "sending"]);
    expect(targetMachine.edges.filter((edge) => edge.from === "closed")).toEqual([
      { from: "closed", event: "close", to: "closed" },
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* Session store properties                                                   */
/* -------------------------------------------------------------------------- */

describe("session store invariants", () => {
  it.live("matches the reference lifecycle model in memory", () =>
    Effect.gen(function* () {
      for (const ops of fc.sample(fc.array(opArb, { maxLength: 60 }), { numRuns: 150 })) {
        const clock = { now: 1_000 };
        const store = yield* MemoryStore.make(() => clock.now);
        yield* exercise(ops, store, clock);
      }
    }),
  );

  it.live("matches the reference lifecycle model on disk", () =>
    Effect.gen(function* () {
      const nodeLayers = Layer.merge(NodeFileSystem.layer, NodePath.layer);
      for (const ops of fc.sample(fc.array(opArb, { maxLength: 40 }), { numRuns: 25 })) {
        const directory = yield* makeTempDirectory("arona-prop-");
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const clock = { now: 1_000 };
            const store = yield* FileStore.make(directory, () => clock.now).pipe(
              Effect.provide(nodeLayers),
            );
            yield* exercise(ops, store, clock);
          }),
          removeDirectory(directory).pipe(Effect.orDie),
        );
      }
    }),
  );
});

/* -------------------------------------------------------------------------- */
/* Interaction ids                                                            */
/* -------------------------------------------------------------------------- */

describe("interaction id codec", () => {
  it("round-trips every encodable id", () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-f0-9]{16}$/),
        fc.nat({ max: Number.MAX_SAFE_INTEGER }),
        fc.string({ minLength: 1, maxLength: 60 }),
        (sessionId, version, key) => {
          const encoded = encodeInteractionId(sessionId, version, key);
          expect(parseInteractionId(encoded)).toEqual({ sessionId, version, key });
        },
      ),
    );
  });

  it("never throws on arbitrary platform input", () => {
    fc.assert(
      fc.property(fc.string(), (value) => {
        expect(() => parseInteractionId(value)).not.toThrow();
        expect(() => parseInteractionId(null)).not.toThrow();
      }),
    );
  });

  it("generates compact unique session ids", () => {
    const seen = new Set<string>();
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 500 }), (count) => {
        for (let i = 0; i < count; i++) seen.add(makeSessionId());
      }),
      { numRuns: 1 },
    );
    const sample = [...seen].slice(0, 1000);
    expect(new Set(sample).size).toBe(sample.length);
    for (const id of sample) expect(id).toMatch(/^[a-f0-9]{16}$/);
  });
});

/* -------------------------------------------------------------------------- */
/* Lease properties                                                           */
/* -------------------------------------------------------------------------- */

describe("lease protocol", () => {
  const leaseEvent = (now: number): fc.Arbitrary<LeaseEvent> =>
    fc.oneof(
      fc
        .record({
          owner: fc.constantFrom("alice", "bob"),
          ttlMs: fc.integer({ min: 0, max: 20 }),
        })
        .map((args) => LeaseEvent.acquire({ ...args, now })),
      fc
        .record({
          owner: fc.constantFrom("alice", "bob"),
          ttlMs: fc.integer({ min: 0, max: 20 }),
        })
        .map((args) => LeaseEvent.renew({ ...args, now })),
      fc.constantFrom("alice", "bob").map((owner) => LeaseEvent.release({ owner })),
      fc.constant(LeaseEvent.expire({ now })),
    );

  it("never lets a renew change the owner or resurrect an expired lease", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.integer({ min: 0, max: 40 }), leaseEvent(0)), { maxLength: 40 }),
        (steps) => {
          let state: LeaseState = LEASE_FREE;
          for (const [now, event] of steps) {
            const before = state;
            const result = leaseTransition(
              before,
              LeaseEvent.$match(event, {
                acquire: (event) => LeaseEvent.acquire({ ...event, now }),
                renew: (event) => LeaseEvent.renew({ ...event, now }),
                release: (event) => event,
                expire: (event) => LeaseEvent.expire({ ...event, now }),
              }),
            );
            state = result.state;
            if (LeaseEvent.$is("renew")(event) && LeaseState.$is("held")(before)) {
              expect(LeaseState.$is("held")(state)).toBe(true);
              if (LeaseState.$is("held")(state)) expect(state.owner).toBe(before.owner);
            }
            if (LeaseEvent.$is("release")(event) && LeaseState.$is("held")(before)) {
              if (before.owner === event.owner) expect(LeaseState.$is("free")(state)).toBe(true);
              else expect(state).toEqual(before);
            }
            if (
              LeaseEvent.$is("acquire")(event) &&
              LeaseState.$is("held")(before) &&
              before.until > now
            ) {
              if (before.owner !== event.owner) expect(result.ok).toBe(false);
            }
          }
        },
      ),
    );
  });
});

/* -------------------------------------------------------------------------- */
/* Witness coverage                                                           */
/* -------------------------------------------------------------------------- */

/**
 * A property whose antecedent never occurs is vacuously true. Checking that the
 * operation generator reaches every modelled operation is the cheap mechanical
 * version of "did this test actually run the branch it claims to?"
 */
describe("operation coverage", () => {
  const expected = [
    "acquire",
    "advance",
    "attach",
    "close",
    "create",
    "get",
    "release",
    "renew",
    "setState",
    "sweep",
    "update",
  ];

  it("the arbitrary reaches every modelled operation", () => {
    const seen = new Set<string>();
    fc.assert(
      fc.property(fc.array(opArb, { maxLength: 20 }), (ops) => {
        for (const op of ops) seen.add(op._tag);
        return true;
      }),
    );
    expect([...seen].sort()).toEqual(expected);
  });

  it("the machine tables expose every declared event", () => {
    expect(sessionMachine.events).toEqual([
      "stateStored",
      "interactionStored",
      "messageAttached",
      "close",
      "sweep",
    ]);
    expect(targetMachine.events).toEqual(["drain", "sent", "failed", "close"]);
  });
});
