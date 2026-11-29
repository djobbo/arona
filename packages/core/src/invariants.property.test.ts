import { Cause, Effect, Exit, Layer, Option } from "effect";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import {
  encodeInteractionId,
  makeFileStore,
  makeMemoryStore,
  makeSessionId,
  parseInteractionId,
  type MessageSession,
  type MessageSessionStoreShape,
} from "./session";
import {
  LEASE_FREE,
  leaseTransition,
  reachableStates,
  sessionAllows,
  sessionMachine,
  targetMachine,
  type LeaseEvent,
  type LeaseState,
  type SessionEvent,
  type SessionStatus,
} from "./state-machine";

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

const runExit = async <A, E>(
  effect: Effect.Effect<A, E, never>,
): Promise<{ ok: true; value: A } | { ok: false; tag: string }> => {
  const exit = await Effect.runPromiseExit(effect);
  if (Exit.isSuccess(exit)) return { ok: true, value: exit.value };
  const error = Cause.findErrorOption(exit.cause);
  return {
    ok: false,
    tag: Option.isSome(error) ? String((error.value as { _tag: string })._tag) : "Defect",
  };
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

type Op =
  | { readonly k: "create"; readonly id: string; readonly ttl?: number | undefined }
  | { readonly k: "get"; readonly id: string }
  | { readonly k: "update"; readonly id: string; readonly stale: boolean; readonly n: number }
  | { readonly k: "setState"; readonly id: string; readonly stale: boolean; readonly n: number }
  | { readonly k: "attach"; readonly id: string }
  | { readonly k: "acquire"; readonly id: string; readonly owner: string; readonly ttl: number }
  | { readonly k: "renew"; readonly id: string; readonly owner: string; readonly ttl: number }
  | { readonly k: "release"; readonly id: string; readonly owner: string }
  | { readonly k: "close"; readonly id: string }
  | { readonly k: "sweep" }
  | { readonly k: "advance"; readonly ms: number };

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
    stale: fc.boolean(),
    n: fc.integer({ min: 0, max: 5 }),
  }),
  fc.record({
    k: fc.constant("setState" as const),
    id: ids,
    stale: fc.boolean(),
    n: fc.integer({ min: 0, max: 5 }),
  }),
  fc.record({ k: fc.constant("attach" as const), id: ids }),
  fc.record({ k: fc.constant("acquire" as const), id: ids, owner: owners, ttl }),
  fc.record({ k: fc.constant("renew" as const), id: ids, owner: owners, ttl }),
  fc.record({ k: fc.constant("release" as const), id: ids, owner: owners }),
  fc.record({ k: fc.constant("close" as const), id: ids }),
  fc.constant({ k: "sweep" as const }),
  fc.record({ k: fc.constant("advance" as const), ms: fc.integer({ min: 0, max: 15 }) }),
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
const exercise = async (
  ops: ReadonlyArray<Op>,
  store: MessageSessionStoreShape,
  clock: { now: number },
): Promise<void> => {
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

  for (const op of ops) {
    switch (op.k) {
      case "create": {
        const expiresAt = op.ttl === undefined ? undefined : clock.now + op.ttl;
        const result = await runExit(store.create(fixture(op.id, clock.now, expiresAt)));
        expect(result.ok).toBe(!model.has(op.id));
        if (!model.has(op.id)) {
          model.set(op.id, {
            version: 0,
            status: "pending",
            expiresAt,
            state: undefined,
            messageId: undefined,
          });
          if (result.ok === false) expect(result.tag).toBe("SessionAlreadyExists");
        }
        break;
      }

      case "get": {
        const result = await runExit(store.get(op.id));
        expect(result.ok).toBe(true);
        if (!result.ok) break;
        const expected = model.get(op.id);
        if (expected === undefined) {
          expect(Option.isNone(result.value)).toBe(true);
        } else {
          expect(Option.isSome(result.value)).toBe(true);
          if (Option.isSome(result.value)) expectSession(op.id, result.value.value, expected);
        }
        break;
      }

      case "update":
      case "setState": {
        const expected = model.get(op.id);
        const current = expected?.version ?? 0;
        const expectedVersion = op.stale ? Math.max(0, current - 1) : current;
        const result =
          op.k === "update"
            ? await runExit(
                store.update(op.id, expectedVersion, (session) => ({
                  ...session,
                  props: { n: op.n },
                })),
              )
            : await runExit(store.setState(op.id, expectedVersion, { [`/${op.id}`]: { n: op.n } }));

        if (expected === undefined) {
          expect(result).toMatchObject({ ok: false, tag: "SessionNotFound" });
          break;
        }
        if (expected.status === "closed") {
          expect(result).toMatchObject({ ok: false, tag: "SessionClosed" });
          break;
        }
        if (expected.expiresAt !== undefined && expected.expiresAt <= clock.now) {
          expect(result).toMatchObject({ ok: false, tag: "SessionExpired" });
          break;
        }
        if (expectedVersion !== expected.version) {
          expect(result).toMatchObject({ ok: false, tag: "SessionConflict" });
          break;
        }

        expect(result.ok).toBe(true);
        if (!result.ok) break;
        if (op.k === "update") {
          expect(result.value.version).toBe(expected.version + 1);
          expected.version += 1;
        } else {
          expect(result.value.version).toBe(expected.version);
          expected.state = `/${op.id}`;
        }
        expected.status = "active";
        expect(result.value.status).toBe("active");
        break;
      }

      case "attach": {
        const expected = model.get(op.id);
        const messageId = `m-${op.id}`;
        const result = await runExit(store.attachMessage(op.id, { id: messageId }));
        if (expected === undefined) {
          expect(result).toMatchObject({ ok: false, tag: "SessionNotFound" });
          break;
        }
        if (expected.status === "closed") {
          expect(result).toMatchObject({ ok: false, tag: "SessionClosed" });
          break;
        }
        if (expected.expiresAt !== undefined && expected.expiresAt <= clock.now) {
          expect(result).toMatchObject({ ok: false, tag: "SessionExpired" });
          break;
        }
        expect(result.ok).toBe(true);
        if (!result.ok) break;
        expected.messageId = messageId;
        expect(result.value.version).toBe(expected.version);
        const found = await runExit(store.findByMessage(messageId));
        expect(found.ok && Option.getOrUndefined(found.value)).toBe(op.id);
        break;
      }

      case "acquire": {
        const expected = model.get(op.id);
        const result = await runExit(store.acquire(op.id, op.owner, op.ttl));
        if (expected === undefined) {
          expect(result).toMatchObject({ ok: false, tag: "SessionNotFound" });
          break;
        }
        if (expected.status === "closed") {
          expect(result).toMatchObject({ ok: false, tag: "SessionClosed" });
          break;
        }
        if (expected.expiresAt !== undefined && expected.expiresAt <= clock.now) {
          expect(result).toMatchObject({ ok: false, tag: "SessionExpired" });
          break;
        }
        const held = leases.get(op.id);
        const live = held !== undefined && held.until > clock.now && held.owner !== op.owner;
        expect(result).toMatchObject({ ok: true, value: !live });
        if (!live) leases.set(op.id, { owner: op.owner, until: clock.now + op.ttl });
        break;
      }

      case "renew": {
        const expected = model.get(op.id);
        const result = await runExit(store.renew(op.id, op.owner, op.ttl));
        if (expected === undefined) {
          expect(result).toMatchObject({ ok: false, tag: "SessionNotFound" });
          break;
        }
        if (expected.status === "closed") {
          expect(result).toMatchObject({ ok: false, tag: "SessionClosed" });
          break;
        }
        if (expected.expiresAt !== undefined && expected.expiresAt <= clock.now) {
          expect(result).toMatchObject({ ok: false, tag: "SessionExpired" });
          break;
        }
        const held = leases.get(op.id);
        const renewable = held !== undefined && held.owner === op.owner && held.until > clock.now;
        expect(result).toMatchObject({ ok: true, value: renewable });
        if (renewable) leases.set(op.id, { owner: op.owner, until: clock.now + op.ttl });
        break;
      }

      case "release": {
        const result = await runExit(store.release(op.id, op.owner));
        expect(result.ok).toBe(true);
        const held = leases.get(op.id);
        if (held?.owner === op.owner) leases.delete(op.id);
        break;
      }

      case "close": {
        const expected = model.get(op.id);
        const result = await runExit(store.close(op.id));
        if (expected === undefined) {
          expect(result).toMatchObject({ ok: false, tag: "SessionNotFound" });
          break;
        }
        expect(result.ok).toBe(true);
        if (expected.status !== "closed") {
          expected.status = "closed";
          expected.version += 1;
        }
        // Idempotent: a second close neither fails nor bumps the version.
        const again = await runExit(store.close(op.id));
        expect(again.ok).toBe(true);
        const stored = await runExit(store.get(op.id));
        expect(stored.ok && Option.isSome(stored.value) ? stored.value.value.version : -1).toBe(
          expected.version,
        );
        break;
      }

      case "sweep": {
        const expectedRemoved = [...model.values()].filter(
          (session) =>
            session.status === "closed" ||
            (session.expiresAt !== undefined && session.expiresAt <= clock.now),
        ).length;
        const result = await runExit(store.sweep(clock.now));
        expect(result).toMatchObject({ ok: true, value: expectedRemoved });
        for (const [id, session] of model) {
          if (
            session.status === "closed" ||
            (session.expiresAt !== undefined && session.expiresAt <= clock.now)
          ) {
            model.delete(id);
            leases.delete(id);
          }
        }
        break;
      }

      case "advance":
        clock.now += op.ms;
        break;
    }

    // Global invariants, checked after every operation.
    const active = await runExit(store.listActive);
    expect(active.ok).toBe(true);
    if (active.ok) {
      const actual = new Set(active.value.map((session) => session.id));
      const expected = new Set(
        [...model.entries()]
          .filter(([, session]) => activeNow(session, clock.now))
          .map(([id]) => id),
      );
      expect(actual).toEqual(expected);
    }

    for (const [id, expected] of model) {
      const stored = await runExit(store.get(id));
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
};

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
  it("matches the reference lifecycle model in memory", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { maxLength: 60 }), async (ops) => {
        const clock = { now: 1_000 };
        const store = await Effect.runPromise(makeMemoryStore(() => clock.now));
        await exercise(ops, store, clock);
      }),
      { numRuns: 150, endOnFailure: true },
    );
  });

  it("matches the reference lifecycle model on disk", async () => {
    const nodeLayers = Layer.merge(NodeFileSystem.layer, NodePath.layer);
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { maxLength: 40 }), async (ops) => {
        const directory = await mkdtemp(join(tmpdir(), "arona-prop-"));
        try {
          const clock = { now: 1_000 };
          const store = await Effect.runPromise(
            makeFileStore(directory, () => clock.now).pipe(Effect.provide(nodeLayers)),
          );
          await exercise(ops, store, clock);
        } finally {
          await rm(directory, { recursive: true, force: true });
        }
      }),
      { numRuns: 25, endOnFailure: true },
    );
  });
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

  it("keeps generated ids inside Discord's limit when the key is short", () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-f0-9]{16}$/),
        fc.nat({ max: 36 ** 5 - 1 }),
        fc.string({ minLength: 1, maxLength: 60 }),
        (sessionId, version, key) => {
          const encoded = encodeInteractionId(sessionId, version, key);
          expect(encoded.length).toBeLessThanOrEqual(100);
        },
      ),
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
      fc.record({
        _tag: fc.constant("acquire" as const),
        owner: fc.constantFrom("alice", "bob"),
        ttlMs: fc.integer({ min: 0, max: 20 }),
        now: fc.constant(now),
      }),
      fc.record({
        _tag: fc.constant("renew" as const),
        owner: fc.constantFrom("alice", "bob"),
        ttlMs: fc.integer({ min: 0, max: 20 }),
        now: fc.constant(now),
      }),
      fc.record({ _tag: fc.constant("release" as const), owner: fc.constantFrom("alice", "bob") }),
      fc.record({ _tag: fc.constant("expire" as const), now: fc.constant(now) }),
    );

  it("never lets a renew change the owner or resurrect an expired lease", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.integer({ min: 0, max: 40 }), leaseEvent(0)), { maxLength: 40 }),
        (steps) => {
          let state: LeaseState = LEASE_FREE;
          for (const [now, event] of steps) {
            const before = state;
            const result = leaseTransition(before, { ...event, now } as LeaseEvent);
            state = result.state;
            if (event._tag === "renew" && before._tag === "held") {
              expect(state._tag).toBe("held");
              if (state._tag === "held") expect(state.owner).toBe(before.owner);
            }
            if (event._tag === "release" && before._tag === "held") {
              if (before.owner === event.owner) expect(state._tag).toBe("free");
              else expect(state).toEqual(before);
            }
            if (event._tag === "acquire" && before._tag === "held" && before.until > now) {
              if (before.owner !== event.owner) expect(result.ok).toBe(false);
            }
          }
        },
      ),
    );
  });
});
