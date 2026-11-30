import type { Renderer } from "@effect/ui";
import { Data, Effect, HashMap, Option, Ref } from "effect";
import {
  LeaseEvent,
  LeaseState,
  isExpired,
  leaseOwnerAt,
  leaseTransition,
  type Lease,
} from "../state-machine";
import {
  SessionAdvance,
  SessionMutation,
  advanceError,
  advanceSession,
  checkSessionMutable,
  isActive,
} from "./advance";
import {
  SessionAlreadyExists,
  SessionClosed,
  SessionConflict,
  SessionExpired,
  SessionLeaseLost,
  SessionNotFound,
  SessionStoreError,
  hget,
  leaseStateOf,
  nowMillis,
  type MessageSession,
  type MessageSessionStoreShape,
  type MutationError,
} from "./schema";

type MutationOutcome = Data.TaggedEnum<{
  ok: { readonly value: MessageSession };
  missing: {};
  conflict: { readonly actual: number };
  closed: {};
  expired: { readonly expiresAt: number };
  leaseLost: {};
}>;

const MutationOutcome = Data.taggedEnum<MutationOutcome>();

interface MemoryState {
  readonly sessions: HashMap.HashMap<string, MessageSession>;
  readonly byMessage: HashMap.HashMap<string, string>;
  readonly leases: HashMap.HashMap<string, Lease>;
}

type LeaseOutcome = Data.TaggedEnum<{
  lease: { readonly ok: boolean };
  missing: {};
  closed: {};
  expired: { readonly expiresAt: number };
}>;

const LeaseOutcome = Data.taggedEnum<LeaseOutcome>();

const emptyMemory = (): MemoryState => ({
  sessions: HashMap.empty(),
  byMessage: HashMap.empty(),
  leases: HashMap.empty(),
});

/** Rebuilds the message index for one session. Shared by every write path. */
const reindex = (
  index: HashMap.HashMap<string, string>,
  previous: MessageSession | undefined,
  next: MessageSession,
): HashMap.HashMap<string, string> => {
  let out = index;
  const previousMessage = previous?.message?.id;
  const nextMessage = next.message?.id;
  if (previousMessage !== undefined && previousMessage !== nextMessage) {
    out = HashMap.remove(out, previousMessage);
  }
  if (nextMessage !== undefined) out = HashMap.set(out, nextMessage, next.id);
  return out;
};

const outcomeError = (
  id: string,
  expected: number,
  outcome: MutationOutcome,
  leaseOwner?: string,
): undefined | MutationError =>
  MutationOutcome.$match(outcome, {
    ok: () => undefined,
    missing: () => new SessionNotFound({ id }),
    conflict: (outcome) => new SessionConflict({ id, expected, actual: outcome.actual }),
    closed: () => new SessionClosed({ id }),
    expired: (outcome) => new SessionExpired({ id, expiresAt: outcome.expiresAt }),
    leaseLost: () => new SessionLeaseLost({ id, owner: leaseOwner ?? "" }),
  });

export const memoryStore = (
  clock: () => number = nowMillis,
): Effect.Effect<MessageSessionStoreShape> =>
  Effect.gen(function* () {
    const ref = yield* Ref.make<MemoryState>(emptyMemory());

    const write = (
      id: string,
      expectedVersion: number,
      update: (current: MessageSession) => MessageSession,
      event: "interactionStored" | "stateStored",
      leaseOwner?: string,
    ): Effect.Effect<MessageSession, MutationError> =>
      Effect.gen(function* () {
        const now = clock();
        const outcome = yield* Ref.modify(ref, (state): readonly [MutationOutcome, MemoryState] => {
          const current = hget(state.sessions, id);
          if (current === undefined) return [MutationOutcome.missing(), state];
          const blocked = checkSessionMutable(current, now);
          if (blocked !== undefined) {
            return [
              blocked instanceof SessionClosed
                ? MutationOutcome.closed()
                : MutationOutcome.expired({ expiresAt: blocked.expiresAt }),
              state,
            ];
          }
          if (
            leaseOwner !== undefined &&
            leaseOwnerAt(leaseStateOf(hget(state.leases, id)), now) !== leaseOwner
          ) {
            return [MutationOutcome.leaseLost(), state];
          }
          if (current.version !== expectedVersion) {
            return [MutationOutcome.conflict({ actual: current.version }), state];
          }
          const advanced = advanceSession(
            current,
            event === "interactionStored"
              ? SessionMutation.update({ now, update })
              : SessionMutation.setState({
                  now,
                  state: update(current).state as Renderer.State,
                }),
          );
          if (SessionAdvance.$is("closed")(advanced)) {
            return [MutationOutcome.closed(), state];
          }
          if (SessionAdvance.$is("expired")(advanced)) {
            return [MutationOutcome.expired({ expiresAt: advanced.expiresAt }), state];
          }
          const next = advanced.session;
          return [
            MutationOutcome.ok({ value: next }),
            {
              ...state,
              sessions: HashMap.set(state.sessions, id, next),
              byMessage: reindex(state.byMessage, current, next),
            },
          ];
        });
        if (MutationOutcome.$is("ok")(outcome)) return outcome.value;
        return yield* outcomeError(id, expectedVersion, outcome, leaseOwner)!;
      });

    const lease = (
      id: string,
      event: Parameters<typeof leaseTransition>[1],
    ): Effect.Effect<
      boolean,
      SessionStoreError | SessionNotFound | SessionClosed | SessionExpired
    > =>
      Effect.gen(function* () {
        const now = clock();
        const outcome = yield* Ref.modify(ref, (state): readonly [LeaseOutcome, MemoryState] => {
          const session = hget(state.sessions, id);
          if (session === undefined) return [LeaseOutcome.missing(), state];
          if (session.status === "closed") return [LeaseOutcome.closed(), state];
          if (isExpired(session, now)) {
            return [LeaseOutcome.expired({ expiresAt: session.expiresAt ?? now }), state];
          }
          const current = leaseStateOf(hget(state.leases, id));
          const result = leaseTransition(current, event);
          return [
            LeaseOutcome.lease({ ok: result.ok }),
            result.changed && LeaseState.$is("held")(result.state)
              ? { ...state, leases: HashMap.set(state.leases, id, result.state) }
              : state,
          ];
        });
        if (LeaseOutcome.$is("lease")(outcome)) return outcome.ok;
        if (LeaseOutcome.$is("missing")(outcome)) return yield* new SessionNotFound({ id });
        if (LeaseOutcome.$is("closed")(outcome)) return yield* new SessionClosed({ id });
        return yield* new SessionExpired({ id, expiresAt: outcome.expiresAt });
      });

    return {
      create: (session) =>
        Ref.modify(ref, (state): readonly [boolean, MemoryState] => {
          if (HashMap.has(state.sessions, session.id)) return [false, state];
          return [
            true,
            {
              ...state,
              sessions: HashMap.set(state.sessions, session.id, session),
              byMessage: reindex(state.byMessage, undefined, session),
            },
          ];
        }).pipe(
          Effect.flatMap((created) =>
            created ? Effect.void : Effect.fail(new SessionAlreadyExists({ id: session.id })),
          ),
        ),
      get: (id) =>
        Ref.get(ref).pipe(Effect.map((state) => Option.fromNullishOr(hget(state.sessions, id)))),
      update: (id, expectedVersion, update, leaseOwner) =>
        write(id, expectedVersion, update, "interactionStored", leaseOwner),
      setState: (id, expectedVersion, state) =>
        write(id, expectedVersion, (current) => ({ ...current, state }), "stateStored"),
      attachMessage: (id, message) =>
        Effect.gen(function* () {
          const now = clock();
          const outcome = yield* Ref.modify(
            ref,
            (state): readonly [MutationOutcome, MemoryState] => {
              const current = hget(state.sessions, id);
              if (current === undefined) return [MutationOutcome.missing(), state];
              const advanced = advanceSession(
                current,
                SessionMutation.attachMessage({ now, message }),
              );
              if (SessionAdvance.$is("closed")(advanced)) {
                return [MutationOutcome.closed(), state];
              }
              if (SessionAdvance.$is("expired")(advanced)) {
                return [MutationOutcome.expired({ expiresAt: advanced.expiresAt }), state];
              }
              const next = advanced.session;
              return [
                MutationOutcome.ok({ value: next }),
                {
                  ...state,
                  sessions: HashMap.set(state.sessions, id, next),
                  byMessage: reindex(state.byMessage, current, next),
                },
              ];
            },
          );
          if (MutationOutcome.$is("ok")(outcome)) return outcome.value;
          return yield* outcomeError(id, 0, outcome)!;
        }),
      findByMessage: (messageId) =>
        Ref.get(ref).pipe(
          Effect.map((state) => Option.fromNullishOr(hget(state.byMessage, messageId))),
        ),
      close: (id) =>
        Ref.modify(ref, (state): readonly [boolean, MemoryState] => {
          const current = hget(state.sessions, id);
          if (current === undefined) return [false, state];
          const advanced = advanceSession(current, SessionMutation.close({ now: clock() }));
          // Keep the message index until sweep so late interactions can find
          // the record and observe a closed session.
          return [
            true,
            SessionAdvance.$is("ok")(advanced)
              ? { ...state, sessions: HashMap.set(state.sessions, id, advanced.session) }
              : state,
          ];
        }).pipe(
          Effect.flatMap((found) =>
            found ? Effect.void : Effect.fail(new SessionNotFound({ id })),
          ),
        ),
      sweep: (now) =>
        Ref.modify(ref, (state): readonly [number, MemoryState] => {
          let removed = 0;
          let sessions = HashMap.empty<string, MessageSession>();
          let byMessage = HashMap.empty<string, string>();
          for (const [id, session] of HashMap.entries(state.sessions)) {
            if (session.status === "closed" || isExpired(session, now)) {
              removed++;
              continue;
            }
            sessions = HashMap.set(sessions, id, session);
            byMessage = reindex(byMessage, undefined, session);
          }
          let leases = HashMap.empty<string, Lease>();
          for (const [id, held] of HashMap.entries(state.leases)) {
            if (HashMap.has(sessions, id)) leases = HashMap.set(leases, id, held);
          }
          return [removed, { sessions, byMessage, leases }];
        }),
      listActive: Ref.get(ref).pipe(
        Effect.map((state) => {
          const now = clock();
          return [...HashMap.values(state.sessions)].filter((session) => isActive(session, now));
        }),
      ),
      acquire: (id, owner, ttlMs) => lease(id, LeaseEvent.acquire({ owner, ttlMs, now: clock() })),
      renew: (id, owner, ttlMs) => lease(id, LeaseEvent.renew({ owner, ttlMs, now: clock() })),
      release: (id, owner) =>
        Ref.update(ref, (state) => {
          const current = leaseStateOf(hget(state.leases, id));
          const result = leaseTransition(current, LeaseEvent.release({ owner }));
          if (!result.changed) return state;
          return {
            ...state,
            leases: LeaseState.$is("free")(result.state)
              ? HashMap.remove(state.leases, id)
              : HashMap.set(state.leases, id, result.state),
          };
        }).pipe(Effect.asVoid),
    };
  });
