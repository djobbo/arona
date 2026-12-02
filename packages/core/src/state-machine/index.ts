import { Data } from "effect";
import { createMachine, type AnyStateMachine } from "xstate";

/**
 * Explicit state machines for the parts of Arona whose correctness depends on
 * ordering: a stored message session, its writer lease, and a message target.
 *
 * The machines are declared with XState 6 (`createMachine`) and hosted by
 * `@xstate/effect` where they need to run. The pure tables consumed by stores
 * are derived from those declarations with `deriveMachineTable` instead of
 * being maintained by hand. `machines.test.ts` checks each table against its
 * declaration, and `actor.test.ts` runs the session machine through
 * `@xstate/effect`.
 *
 * The session/lease tables are also mirrored by the bounded TLA+ model in
 * `specs/SessionStore.tla`.
 */

/* -------------------------------------------------------------------------- */
/* Generic table derived from an XState declaration                           */
/* -------------------------------------------------------------------------- */

export interface StateMachineTable<State extends string, Event extends string> {
  /** The XState machine id, used in diagnostics. */
  readonly id: string;
  readonly initial: State;
  readonly states: ReadonlyArray<State>;
  readonly events: ReadonlyArray<Event>;
  readonly terminal: ReadonlyArray<State>;
  readonly edges: ReadonlyArray<{
    readonly from: State;
    readonly event: Event;
    readonly to: State;
  }>;
}

/** The state after `event`, or `undefined` when the event is illegal there. */
export const transition = <State extends string, Event extends string>(
  machine: StateMachineTable<State, Event>,
  state: State,
  event: Event,
): State | undefined => {
  for (const edge of machine.edges) {
    if (edge.from === state && edge.event === event) return edge.to;
  }
  return undefined;
};

export const canTransition = <State extends string, Event extends string>(
  machine: StateMachineTable<State, Event>,
  state: State,
  event: Event,
): boolean => transition(machine, state, event) !== undefined;

/**
 * A caller asked for an edge the declaration does not allow.
 *
 * Silent coercion (`?? "closed"`) hides the mistake at the exact call site that
 * made it. This error keeps the state and event, so a stack trace points at the
 * transition that is missing from the machine.
 */
export class IllegalTransitionError extends Error {
  readonly code = "state-machine/illegal-transition";

  constructor(
    readonly machineName: string,
    readonly from: string,
    readonly event: string,
  ) {
    super(`${machineName}: illegal transition "${from}" --${event}-->`);
    this.name = "IllegalTransitionError";
  }
}

/** The next state, or an `IllegalTransitionError` when the edge is missing. */
export const transitionOrThrow = <State extends string, Event extends string>(
  machine: StateMachineTable<State, Event>,
  state: State,
  event: Event,
): State => {
  const next = transition(machine, state, event);
  if (next === undefined) {
    throw new IllegalTransitionError(machine.id, state, event);
  }
  return next;
};

export const isTerminal = <State extends string, Event extends string>(
  machine: StateMachineTable<State, Event>,
  state: State,
): boolean => machine.terminal.includes(state);

/** Every state reachable from `machine.initial` by any sequence of events. */
export const reachableStates = <State extends string, Event extends string>(
  machine: StateMachineTable<State, Event>,
): ReadonlySet<State> => {
  const reached = new Set<State>([machine.initial]);
  const queue: State[] = [machine.initial];
  // Index cursor instead of `shift()`: keeps the walk O(states + edges).
  for (let index = 0; index < queue.length; index += 1) {
    const state = queue[index];
    if (state === undefined) continue;
    for (const edge of machine.edges) {
      if (edge.from !== state || reached.has(edge.to)) continue;
      reached.add(edge.to);
      queue.push(edge.to);
    }
  }
  return reached;
};

const includes = <Value extends string>(
  values: ReadonlyArray<Value>,
  candidate: string,
): candidate is Value => values.some((value) => value === candidate);

/**
 * Builds the runtime transition table from an XState declaration.
 *
 * A declaration that names a state or event the caller does not know is a
 * programming error, not a silently ignored edge, so it throws during module
 * initialisation.
 */
const known = <Value extends string>(
  values: ReadonlyArray<Value>,
  candidate: string,
  kind: string,
): Value => {
  if (!includes(values, candidate)) {
    throw new Error(`Unknown ${kind} in state machine: ${candidate}`);
  }
  return candidate;
};

/**
 * Derives a runtime transition table from an XState 6 machine declaration.
 * The table is a pure value, so consumers that cannot run an Effect (stores,
 * synchronous lifecycle objects) still share the machine's single topology.
 *
 * Only the legal `from -> event -> to` edges are exposed. Guards and context
 * assignment stay in Effect-side pure functions (see `leaseTransition`), which
 * keeps the table cheap for synchronous callers.
 */
export const deriveMachineTable = <State extends string, Event extends string>(options: {
  readonly initial: State;
  readonly states: ReadonlyArray<State>;
  readonly events: ReadonlyArray<Event>;
  readonly terminal: ReadonlyArray<State>;
  readonly machine: AnyStateMachine;
}): StateMachineTable<State, Event> => {
  const seen = new Set<string>();
  const edges: Array<{ readonly from: State; readonly event: Event; readonly to: State }> = [];

  for (const node of Object.values(options.machine.states)) {
    const from = known(options.states, node.key, "source state");
    for (const [eventType, definitions] of node.transitions) {
      // XState emits internal completion events for invoked actors; they are
      // not part of the public event protocol the table exposes.
      if (eventType.startsWith("xstate.")) continue;
      const event = known(options.events, eventType, "event");
      for (const definition of definitions) {
        for (const target of definition.target ?? []) {
          const to = known(options.states, target.key, "target state");
          const key = `${from}\u0000${event}\u0000${to}`;
          if (seen.has(key)) continue;
          seen.add(key);
          edges.push({ from, event, to });
        }
      }
    }
  }

  return {
    id: typeof options.machine.id === "string" ? options.machine.id : "arona/state-machine",
    initial: options.initial,
    states: options.states,
    events: options.events,
    terminal: options.terminal,
    edges,
  };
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
export const sessionModel = createMachine({
  id: "arona/session",
  initial: "pending",
  states: {
    pending: {
      on: {
        stateStored: { target: "active" },
        interactionStored: { target: "active" },
        messageAttached: { target: "pending" },
        close: { target: "closed" },
        sweep: { target: "gone" },
      },
    },
    active: {
      on: {
        stateStored: { target: "active" },
        interactionStored: { target: "active" },
        messageAttached: { target: "active" },
        close: { target: "closed" },
        sweep: { target: "gone" },
      },
    },
    closed: {
      on: {
        close: { target: "closed" },
        sweep: { target: "gone" },
      },
    },
    gone: {},
  },
});

export const sessionMachine: StateMachineTable<SessionStatus | Gone, SessionEvent> =
  deriveMachineTable({
    initial: "pending",
    states: ["pending", "active", "closed", GONE],
    events: ["stateStored", "interactionStored", "messageAttached", "close", "sweep"],
    terminal: [GONE],
    machine: sessionModel,
  });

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

type Held = { readonly owner: string; readonly until: number };

type AcquirePayload = { readonly owner: string; readonly ttlMs: number; readonly now: number };
type RenewPayload = { readonly owner: string; readonly ttlMs: number; readonly now: number };
type ReleasePayload = { readonly owner: string };
type ExpirePayload = { readonly now: number };

const heldAfterAcquire = (event: AcquirePayload): Held => ({
  owner: event.owner,
  until: event.now + event.ttlMs,
});

const heldAfterRenew = (state: Held, event: RenewPayload): Held => ({
  owner: state.owner,
  until: event.now + event.ttlMs,
});

const mayAcquire = (state: Held, event: AcquirePayload): boolean =>
  state.until <= event.now || state.owner === event.owner;

const mayRenew = (state: Held, event: RenewPayload): boolean =>
  state.owner === event.owner && state.until > event.now;

const mayRelease = (state: Held, event: ReleasePayload): boolean => state.owner === event.owner;

const mayExpire = (state: Held, event: ExpirePayload): boolean => state.until <= event.now;

/**
 * The lease topology. Guards and next values live in the pure functions above
 * and are applied by `leaseTransition`, so the table stays synchronous while
 * XState owns the legal state graph.
 */
export const leaseModel = createMachine({
  id: "arona/lease",
  initial: "free",
  states: {
    free: {
      on: {
        acquire: { target: "held" },
      },
    },
    held: {
      on: {
        acquire: { target: "held" },
        renew: { target: "held" },
        release: { target: "free" },
        expire: { target: "free" },
      },
    },
  },
});

export type LeaseStatus = "free" | "held";
export type LeaseEventName = "acquire" | "renew" | "release" | "expire";

export const leaseMachine: StateMachineTable<LeaseStatus, LeaseEventName> = deriveMachineTable({
  initial: "free",
  states: ["free", "held"],
  events: ["acquire", "renew", "release", "expire"],
  terminal: [],
  machine: leaseModel,
});

const leaseStatusOf = LeaseState.$match({
  free: () => "free" as const,
  held: () => "held" as const,
});

const leaseEventName = LeaseEvent.$match({
  acquire: () => "acquire" as const,
  renew: () => "renew" as const,
  release: () => "release" as const,
  expire: () => "expire" as const,
});

const granted = (state: LeaseState): LeaseTransition => ({ state, ok: true, changed: true });
const denied = (state: LeaseState): LeaseTransition => ({ state, ok: false, changed: false });

/**
 * The single-writer lease protocol.
 *
 * Invariants (checked exhaustively in `machines.test.ts`, by the reference
 * model in `invariants.property.test.ts` and by TLC in
 * `specs/SessionStore.tla`):
 *
 * 1. A live lease (`until > now`) has exactly one owner.
 * 2. `acquire` by a different owner never succeeds while another live lease
 *    exists.
 * 3. `renew` never changes the owner and never resurrects an expired lease.
 * 4. Only the owner can release.
 * 5. TTL is measured from the caller's `now`; an expired lease is free.
 *
 * The legal source states come from `leaseMachine`; the guards and next values
 * are the pure `may*` and `heldAfter*` functions above, shared with the model
 * tests and the reference property model.
 */
export const leaseTransition = (state: LeaseState, event: LeaseEvent): LeaseTransition => {
  if (!canTransition(leaseMachine, leaseStatusOf(state), leaseEventName(event))) {
    return denied(state);
  }

  return LeaseEvent.$match(event, {
    acquire: (value) => {
      if (LeaseState.$is("held")(state) && !mayAcquire(state, value)) return denied(state);
      return granted(LeaseState.held(heldAfterAcquire(value)));
    },
    renew: (value) => {
      if (!LeaseState.$is("held")(state) || !mayRenew(state, value)) return denied(state);
      return granted(LeaseState.held(heldAfterRenew(state, value)));
    },
    release: (value) => {
      if (!LeaseState.$is("held")(state) || !mayRelease(state, value)) return denied(state);
      return granted(LEASE_FREE);
    },
    expire: (value) => {
      if (!LeaseState.$is("held")(state) || !mayExpire(state, value)) return denied(state);
      return granted(LEASE_FREE);
    },
  });
};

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
export const targetModel = createMachine({
  id: "arona/message-target",
  initial: "idle",
  states: {
    idle: {
      on: {
        drain: { target: "sending" },
        close: { target: "closed" },
      },
    },
    sending: {
      on: {
        sent: { target: "idle" },
        failed: { target: "idle" },
        close: { target: "closed" },
      },
    },
    closed: {
      on: {
        close: { target: "closed" },
      },
    },
  },
});

export const targetMachine: StateMachineTable<TargetState, TargetEvent> = deriveMachineTable({
  initial: "idle",
  states: ["idle", "sending", "closed"],
  events: ["drain", "sent", "failed", "close"],
  terminal: ["closed"],
  machine: targetModel,
});

export type TargetMode = "live" | "paused";
export type TargetModeEvent = "pause" | "resume";

/**
 * Pausing is a mode beside the send lifecycle, not a fourth send state: a
 * send already in flight still settles, and the target holds the queued
 * snapshot once it is idle again.
 *
 * ```
 *   live ◀──resume──▶ paused
 * ```
 */
export const targetModeModel = createMachine({
  id: "arona/message-target-mode",
  initial: "live",
  states: {
    live: {
      on: {
        pause: { target: "paused" },
      },
    },
    paused: {
      on: {
        resume: { target: "live" },
      },
    },
  },
});

export const targetModeMachine: StateMachineTable<TargetMode, TargetModeEvent> = deriveMachineTable(
  {
    initial: "live",
    states: ["live", "paused"],
    events: ["pause", "resume"],
    terminal: [],
    machine: targetModeModel,
  },
);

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
export const rootModel = createMachine({
  id: "arona/message-root",
  initial: "open",
  states: {
    open: {
      on: {
        close: { target: "closing" },
      },
    },
    closing: {
      on: {
        closed: { target: "closed" },
      },
    },
    closed: {
      on: {
        close: { target: "closed" },
      },
    },
  },
});

export const rootMachine: StateMachineTable<RootState, RootEvent> = deriveMachineTable({
  initial: "open",
  states: ["open", "closing", "closed"],
  events: ["close", "closed"],
  terminal: ["closed"],
  machine: rootModel,
});

export type RootMode = "live" | "paused";
export type RootModeEvent = "pause" | "resume";

/**
 * A root drops interactions and holds live edits while paused; closing the
 * root is the separate lifecycle in `rootModel`.
 *
 * ```
 *   live ◀──resume──▶ paused
 * ```
 */
export const rootModeModel = createMachine({
  id: "arona/message-root-mode",
  initial: "live",
  states: {
    live: {
      on: {
        pause: { target: "paused" },
      },
    },
    paused: {
      on: {
        resume: { target: "live" },
      },
    },
  },
});

export const rootModeMachine: StateMachineTable<RootMode, RootModeEvent> = deriveMachineTable({
  initial: "live",
  states: ["live", "paused"],
  events: ["pause", "resume"],
  terminal: [],
  machine: rootModeModel,
});

/* -------------------------------------------------------------------------- */
/* Interaction lease wait                                                     */
/* -------------------------------------------------------------------------- */

export type InteractionState = "idle" | "waiting" | "running";
export type InteractionEvent = "arrive" | "start" | "expire" | "finish";

/**
 * A buffered interaction waiting for a writer lease.
 *
 * ```
 *   idle ──arrive──▶ waiting ──start──▶ running ──finish──▶ idle
 *                       │
 *                       └──expire──▶ idle
 * ```
 *
 * The wait is bounded by the caller's deadline: a press that loses the lease
 * race waits briefly for the current writer, then either runs (`start`) or is
 * dropped with an explicit `expire`. This is the "coyote time" for a user
 * action that arrives just outside the legal window.
 */
export const interactionModel = createMachine({
  id: "arona/interaction",
  initial: "idle",
  states: {
    idle: {
      on: {
        arrive: { target: "waiting" },
      },
    },
    waiting: {
      on: {
        start: { target: "running" },
        expire: { target: "idle" },
      },
    },
    running: {
      on: {
        finish: { target: "idle" },
        expire: { target: "idle" },
      },
    },
  },
});

export const interactionMachine: StateMachineTable<InteractionState, InteractionEvent> =
  deriveMachineTable({
    initial: "idle",
    states: ["idle", "waiting", "running"],
    events: ["arrive", "start", "expire", "finish"],
    terminal: [],
    machine: interactionModel,
  });
