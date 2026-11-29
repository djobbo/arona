import { Data } from "effect";

/**
 * Explicit state machines for the parts of Arona whose correctness depends on
 * ordering: a stored message session, its writer lease, and a message target.
 *
 * Everything here is pure. Stores and targets call these functions so the
 * legal transitions live in one place instead of being implied by branches
 * spread across memory, file, D1, KV, Discord and Slack implementations.
 *
 * The same tables are consumed by the bounded model checker in
 * `invariants.property.test.ts` and by `specs/SessionStore.tla`.
 */

/* -------------------------------------------------------------------------- */
/* Generic machine                                                            */
/* -------------------------------------------------------------------------- */

export interface Machine<State extends string, Event extends string> {
  readonly initial: State;
  readonly states: ReadonlyArray<State>;
  readonly terminal: ReadonlyArray<State>;
  readonly edges: ReadonlyArray<{
    readonly from: State;
    readonly event: Event;
    readonly to: State;
  }>;
}

/** The state after `event`, or `undefined` when the event is illegal there. */
export const transition = <State extends string, Event extends string>(
  machine: Machine<State, Event>,
  state: State,
  event: Event,
): State | undefined => {
  for (const edge of machine.edges) {
    if (edge.from === state && edge.event === event) return edge.to;
  }
  return undefined;
};

export const canTransition = <State extends string, Event extends string>(
  machine: Machine<State, Event>,
  state: State,
  event: Event,
): boolean => transition(machine, state, event) !== undefined;

export const isTerminal = <State extends string, Event extends string>(
  machine: Machine<State, Event>,
  state: State,
): boolean => machine.terminal.includes(state);

/** Every state reachable from `machine.initial` by any sequence of events. */
export const reachableStates = <State extends string, Event extends string>(
  machine: Machine<State, Event>,
): ReadonlySet<State> => {
  const reached = new Set<State>([machine.initial]);
  const queue: State[] = [machine.initial];
  while (queue.length > 0) {
    const state = queue.shift()!;
    for (const edge of machine.edges) {
      if (edge.from !== state || reached.has(edge.to)) continue;
      reached.add(edge.to);
      queue.push(edge.to);
    }
  }
  return reached;
};

/* -------------------------------------------------------------------------- */
/* Message session lifecycle                                                  */
/* -------------------------------------------------------------------------- */

export type SessionStatus = "pending" | "active" | "closed";

/** A session that `sweep` has removed. It is not a stored status. */
export const GONE = "gone" as const;
export type Gone = typeof GONE;

export type SessionEvent =
  | "stateStored"
  | "interactionStored"
  | "messageAttached"
  | "close"
  | "sweep";

/**
 * Stored session lifecycle.
 *
 * ```
 *            stateStored / interactionStored
 *   pending ─────────────────────────────────▶ active
 *      │  messageAttached                        │  messageAttached
 *      └─────────────────┐                      │
 *                        ▼                      │
 *                      pending                  │
 *                                               │ close
 *   pending / active ───────────────────────────▶ closed
 *   pending / active / closed ──── sweep ───────▶ gone
 * ```
 *
 * `close` is idempotent: closing a closed session stays closed. A closed
 * session rejects every mutation except `close` and `sweep`; that is what
 * makes "closed" terminal instead of a hint.
 */
export const sessionMachine: Machine<SessionStatus | Gone, SessionEvent> = {
  initial: "pending",
  states: ["pending", "active", "closed", GONE],
  terminal: [GONE],
  edges: [
    { from: "pending", event: "stateStored", to: "active" },
    { from: "pending", event: "interactionStored", to: "active" },
    { from: "pending", event: "messageAttached", to: "pending" },
    { from: "pending", event: "close", to: "closed" },
    { from: "pending", event: "sweep", to: GONE },
    { from: "active", event: "stateStored", to: "active" },
    { from: "active", event: "interactionStored", to: "active" },
    { from: "active", event: "messageAttached", to: "active" },
    { from: "active", event: "close", to: "closed" },
    { from: "active", event: "sweep", to: GONE },
    { from: "closed", event: "close", to: "closed" },
    { from: "closed", event: "sweep", to: GONE },
  ],
};

/** Derived expiry: an expired session is logically `gone` even before sweep. */
export const isExpired = (
  session: { readonly expiresAt?: number | undefined },
  now: number,
): boolean => session.expiresAt !== undefined && session.expiresAt <= now;

/** The state a record is in at `now`, folding expiry into the machine. */
export const sessionStateAt = (
  status: SessionStatus,
  expiresAt: number | undefined,
  now: number,
): SessionStatus | Gone => (expiresAt !== undefined && expiresAt <= now ? GONE : status);

/** Whether `event` is legal in the record's state at `now`. */
export const sessionAllows = (
  status: SessionStatus,
  expiresAt: number | undefined,
  now: number,
  event: SessionEvent,
): boolean => {
  const state = sessionStateAt(status, expiresAt, now);
  if (state === GONE) return event === "sweep";
  return canTransition(sessionMachine, state, event);
};

/* -------------------------------------------------------------------------- */
/* Writer lease                                                               */
/* -------------------------------------------------------------------------- */

/** A lease as stored next to a session. */
export interface Lease {
  readonly owner: string;
  readonly until: number;
}

export type LeaseState = Data.TaggedEnum<{
  free: {};
  held: { readonly owner: string; readonly until: number };
}>;

export const LeaseState = Data.taggedEnum<LeaseState>();

export const LEASE_FREE: LeaseState = LeaseState.free();

export type LeaseEvent = Data.TaggedEnum<{
  acquire: { readonly owner: string; readonly ttlMs: number; readonly now: number };
  renew: { readonly owner: string; readonly ttlMs: number; readonly now: number };
  release: { readonly owner: string };
  expire: { readonly now: number };
}>;

export const LeaseEvent = Data.taggedEnum<LeaseEvent>();

export interface LeaseTransition {
  readonly state: LeaseState;
  /** Whether the caller's request was granted. */
  readonly ok: boolean;
  /** Whether the stored lease must be written back. */
  readonly changed: boolean;
}

const held = (owner: string, until: number): LeaseState => LeaseState.held({ owner, until });

/**
 * The single-writer lease protocol.
 *
 * Invariants (checked exhaustively in `invariants.property.test.ts` and by
 * TLC in `specs/SessionStore.tla`):
 *
 * 1. A live lease (`until > now`) has exactly one owner.
 * 2. `acquire` by a different owner never succeeds while another live lease
 *    exists.
 * 3. `renew` never changes the owner and never resurrects an expired lease.
 * 4. Only the owner can release.
 * 5. TTL is measured from the caller's `now`; an expired lease is free.
 */
export const leaseTransition = (state: LeaseState, event: LeaseEvent): LeaseTransition =>
  LeaseEvent.$match(event, {
    acquire: (event) => {
      if (LeaseState.$is("held")(state) && state.until > event.now && state.owner !== event.owner) {
        return { state, ok: false, changed: false };
      }
      const next = held(event.owner, event.now + event.ttlMs);
      return { state: next, ok: true, changed: true };
    },
    renew: (event) => {
      if (
        !LeaseState.$is("held")(state) ||
        state.owner !== event.owner ||
        state.until <= event.now
      ) {
        return { state, ok: false, changed: false };
      }
      return {
        state: held(event.owner, event.now + event.ttlMs),
        ok: true,
        changed: true,
      };
    },
    release: (event) => {
      if (!LeaseState.$is("held")(state) || state.owner !== event.owner) {
        return { state, ok: false, changed: false };
      }
      return { state: LEASE_FREE, ok: true, changed: true };
    },
    expire: (event) => {
      if (!LeaseState.$is("held")(state) || state.until > event.now) {
        return { state, ok: false, changed: false };
      }
      return { state: LEASE_FREE, ok: true, changed: true };
    },
  });

/** Whether `owner` may write at `now`. */
export const leaseOwnerAt = (state: LeaseState, now: number): string | undefined =>
  LeaseState.$is("held")(state) && state.until > now ? state.owner : undefined;

/* -------------------------------------------------------------------------- */
/* Message target                                                             */
/* -------------------------------------------------------------------------- */

export type TargetState = "idle" | "sending" | "closed";
export type TargetEvent = "drain" | "sent" | "failed" | "close";

/**
 * The target keeps at most one in-flight platform request.
 *
 * ```
 *   idle ──drain──▶ sending ──sent/failed──▶ idle
 *     │                │
 *     └──────close─────┴──────▶ closed
 * ```
 *
 * `closed` is terminal. `sent`/`failed` always return to `idle` so a failed
 * send can be retried; only a successful send may advance `lastSent`.
 */
export const targetMachine: Machine<TargetState, TargetEvent> = {
  initial: "idle",
  states: ["idle", "sending", "closed"],
  terminal: ["closed"],
  edges: [
    { from: "idle", event: "drain", to: "sending" },
    { from: "sending", event: "sent", to: "idle" },
    { from: "sending", event: "failed", to: "idle" },
    { from: "idle", event: "close", to: "closed" },
    { from: "sending", event: "close", to: "closed" },
    { from: "closed", event: "close", to: "closed" },
  ],
};

/* -------------------------------------------------------------------------- */
/* Message root                                                               */
/* -------------------------------------------------------------------------- */

export type RootState = "open" | "closing" | "closed";
export type RootEvent = "close" | "closed";

/**
 * Closing a root is idempotent and single-flight.
 *
 * ```
 *   open ──close──▶ closing ──closed──▶ closed
 *     │                                  ▲
 *     └──────────────close───────────────┘
 * ```
 */
export const rootMachine: Machine<RootState, RootEvent> = {
  initial: "open",
  states: ["open", "closing", "closed"],
  terminal: ["closed"],
  edges: [
    { from: "open", event: "close", to: "closing" },
    { from: "closing", event: "closed", to: "closed" },
    { from: "closed", event: "close", to: "closed" },
  ],
};
