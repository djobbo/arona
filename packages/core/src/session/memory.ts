import type { Renderer } from "effect/ui";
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
  advanceSession,
  checkSessionMutable,
  isActive,
} from "./advance";
import {
  SessionClosed,
  SessionExpired,
  SessionNotFound,
  SessionStoreError,
  hget,
  leaseStateOf,
  nowMillis,
  sessionAlreadyExists,
  sessionClosed,
  sessionConflict,
  sessionExpired,
  sessionLeaseLost,
  sessionNotFound,
  sessionPageLimit,
  type MessageSession,
  type MutationError,
  type SessionPage,
  type StrongMessageSessionStore,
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
  /**
   * Ascending session ids, or `null` after a mutation invalidated the cache.
   *
   * Paging sorts the ids once and reuses that order for the next page. A
   * resume walk over a restarting bot asks for consecutive pages of a store
   * nobody is writing, so one sort replaces one sort per page. `create` and
   * `sweep` clear the cache; session updates do not change the id set.
   */
  readonly sortedIds: ReadonlyArray<string> | null;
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
  sortedIds: [],
});

/** The cached ascending ids, rebuilding the order when a write invalidated it. */
const sortedIdsOf = (state: MemoryState): ReadonlyArray<string> =>
  state.sortedIds ?? [...HashMap.keys(state.sessions)].sort();

/** The first index whose id sorts after `cursor`, found by binary search. */
const firstIdAfter = (ids: ReadonlyArray<string>, cursor: string | undefined): number => {
  if (cursor === undefined) return 0;
  let low = 0;
  let high = ids.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const value = ids[middle];
    if (value === undefined || value > cursor) high = middle;
    else low = middle + 1;
  }
  return low;
};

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
    missing: () => sessionNotFound(id),
    conflict: (outcome) => sessionConflict(id, expected, outcome.actual),
    closed: () => sessionClosed(id),
    expired: (outcome) => sessionExpired(id, outcome.expiresAt),
    leaseLost: () => sessionLeaseLost(id, leaseOwner ?? ""),
  });

export const memoryStore = (
  clock: () => number = nowMillis,
): Effect.Effect<StrongMessageSessionStore> =>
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
        if (LeaseOutcome.$is("missing")(outcome)) return yield* sessionNotFound(id);
        if (LeaseOutcome.$is("closed")(outcome)) return yield* sessionClosed(id);
        return yield* sessionExpired(id, outcome.expiresAt);
      });

    return {
      consistency: "strong",
      create: (session) =>
        Ref.modify(ref, (state): readonly [boolean, MemoryState] => {
          if (HashMap.has(state.sessions, session.id)) return [false, state];
          return [
            true,
            {
              ...state,
              sessions: HashMap.set(state.sessions, session.id, session),
              byMessage: reindex(state.byMessage, undefined, session),
              sortedIds: null,
            },
          ];
        }).pipe(
          Effect.flatMap((created) =>
            created ? Effect.void : Effect.fail(sessionAlreadyExists(session.id)),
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
          Effect.flatMap((found) => (found ? Effect.void : Effect.fail(sessionNotFound(id)))),
        ),
      sweep: (now, options = {}) =>
        Ref.modify(ref, (state) => {
          const limit = sessionPageLimit(options.limit);
          const ids = sortedIdsOf(state);
          let sessions = state.sessions;
          let byMessage = state.byMessage;
          let leases = state.leases;
          let removed = 0;
          let examined = 0;
          let last: string | undefined;
          const removedIds: Array<string> = [];

          for (let index = firstIdAfter(ids, options.cursor); index < ids.length; index++) {
            if (examined === limit) break;
            const id = ids[index];
            if (id === undefined) continue;
            const session = hget(state.sessions, id);
            if (session === undefined) continue;
            examined += 1;
            last = id;
            if (isActive(session, now)) continue;

            sessions = HashMap.remove(sessions, id);
            leases = HashMap.remove(leases, id);
            if (session.message !== undefined) {
              byMessage = HashMap.remove(byMessage, session.message.id);
            }
            removedIds.push(id);
            removed += 1;
          }

          if (removed === 0) {
            return [
              { removed, ...(examined === limit && last !== undefined ? { cursor: last } : {}) },
              state,
            ];
          }
          // Removing ids keeps the order, so the cache survives a sweep.
          const removedSet = new Set(removedIds);
          const remaining = ids.filter((id) => !removedSet.has(id));
          return [
            { removed, ...(examined === limit && last !== undefined ? { cursor: last } : {}) },
            { sessions, byMessage, leases, sortedIds: remaining },
          ];
        }),
      listActive: (options = {}) =>
        Ref.modify(ref, (state): readonly [SessionPage, MemoryState] => {
          const now = clock();
          const limit = sessionPageLimit(options.limit);
          const ids = sortedIdsOf(state);
          const sessions: Array<MessageSession> = [];
          let examined = 0;
          let last: string | undefined;

          for (let index = firstIdAfter(ids, options.cursor); index < ids.length; index++) {
            if (examined === limit) break;
            const id = ids[index];
            if (id === undefined) continue;
            const session = hget(state.sessions, id);
            if (session === undefined) continue;
            examined += 1;
            last = id;
            if (isActive(session, now)) sessions.push(session);
          }

          const page: SessionPage = {
            sessions,
            ...(examined === limit && last !== undefined ? { cursor: last } : {}),
          };
          return [page, state.sortedIds === null ? { ...state, sortedIds: ids } : state];
        }),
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
