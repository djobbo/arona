import { Machine } from "@typeonce/effect-machine";
import { Data, Schema } from "effect";

/**
 * Explicit state machines for the parts of Arona whose correctness depends on
 * ordering: a stored message session, its writer lease, and a message target.
 *
 * The machines are declared with `@typeonce/effect-machine`, so the topology,
 * event protocol and guards are schema-first and type-checked. The pure tables
 * consumed by stores are derived from those declarations instead of being
 * maintained by hand. The same models are checked by `machines.test.ts`.
 *
 * The session/lease tables are also mirrored by the bounded TLA+ model in
 * `specs/SessionStore.tla`.
 */

/* -------------------------------------------------------------------------- */
/* Generic table derived from an effect-machine declaration                   */
/* -------------------------------------------------------------------------- */

export interface StateMachineTable<State extends string, Event extends string> {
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

const eventNameOf = (trigger: unknown): string | undefined => {
  if (typeof trigger !== "object" || trigger === null) return undefined;
  if (!("type" in trigger) || trigger.type !== "event") return undefined;
  if (!("event" in trigger) || typeof trigger.event !== "string") return undefined;
  return trigger.event;
};

const targetNameOf = (branch: unknown): string | undefined => {
  if (typeof branch !== "object" || branch === null) return undefined;
  if (!("target" in branch) || typeof branch.target !== "string") return undefined;
  return branch.target;
};

type TransitionDefinition = Machine.Machine.TransitionDefinition;

interface TableDefinition {
  readonly source: string;
  readonly trigger: TransitionDefinition["trigger"];
  readonly branches: TransitionDefinition["branches"];
}

const tableDefinition = (definition: TransitionDefinition): TableDefinition => ({
  source: definition.source,
  trigger: definition.trigger,
  branches: definition.branches,
});

/**
 * Builds the runtime transition table from the machine's declared transitions.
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

const edgesForDefinition = <State extends string, Event extends string>(
  definition: TableDefinition,
  states: ReadonlyArray<State>,
  events: ReadonlyArray<Event>,
): ReadonlyArray<{ readonly from: State; readonly event: Event; readonly to: State }> => {
  const event = eventNameOf(definition.trigger);
  if (event === undefined) return [];
  const from = known(states, definition.source, "source state");
  const knownEvent = known(events, event, "event");

  return definition.branches.flatMap((branch) => {
    const target = targetNameOf(branch);
    if (target === undefined) return [];
    return [{ from, event: knownEvent, to: known(states, target, "target state") }];
  });
};

const buildTable = <State extends string, Event extends string>(options: {
  readonly initial: State;
  readonly states: ReadonlyArray<State>;
  readonly events: ReadonlyArray<Event>;
  readonly terminal: ReadonlyArray<State>;
  readonly definitions: ReadonlyArray<TransitionDefinition>;
}): StateMachineTable<State, Event> => {
  const edges = options.definitions.flatMap((declaration) =>
    edgesForDefinition(tableDefinition(declaration), options.states, options.events),
  );

  return {
    initial: options.initial,
    states: options.states,
    terminal: options.terminal,
    edges,
  };
};

/**
 * Derives a runtime transition table from a schema-first `@typeonce/effect-machine`
 * declaration. The table is a pure value, so consumers that cannot run an
 * Effect (stores, synchronous lifecycle objects) still share the single model.
 */
export const deriveMachineTable = buildTable;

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

const SessionMachineEvents = Machine.events({
  stateStored: {},
  interactionStored: {},
  messageAttached: {},
  close: {},
  sweep: {},
});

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
export const sessionModel = Machine.make({
  id: "arona/session",
  root: Machine.state({
    states: { pending: {}, active: {}, closed: {}, gone: {} },
  }),
  events: SessionMachineEvents,
}).handle({
  initial: { target: "pending" },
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

export const sessionMachine: StateMachineTable<SessionStatus | Gone, SessionEvent> = buildTable({
  initial: "pending",
  states: ["pending", "active", "closed", GONE],
  events: ["stateStored", "interactionStored", "messageAttached", "close", "sweep"],
  terminal: [GONE],
  definitions: Machine.transitionDefinitions(sessionModel),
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

const LeaseMachineEvents = Machine.events({
  acquire: { owner: Schema.String, ttlMs: Schema.Finite, now: Schema.Finite },
  renew: { owner: Schema.String, ttlMs: Schema.Finite, now: Schema.Finite },
  release: { owner: Schema.String },
  expire: { now: Schema.Finite },
});

export const leaseModel = Machine.make({
  id: "arona/lease",
  root: Machine.state({
    states: {
      free: {},
      held: { fields: { owner: Schema.String, until: Schema.Finite } },
    },
  }),
  events: LeaseMachineEvents,
}).handle({
  initial: { target: "free" },
  states: {
    free: {
      on: {
        acquire: {
          target: "held",
          data: ({ event }) => heldAfterAcquire(event),
        },
      },
    },
    held: {
      on: {
        acquire: {
          target: "held",
          data: ({ event }) => heldAfterAcquire(event),
          guard: ({ state, event }) => mayAcquire(state, event),
        },
        renew: {
          target: "held",
          data: ({ state, event }) => heldAfterRenew(state, event),
          guard: ({ state, event }) => mayRenew(state, event),
        },
        release: {
          target: "free",
          guard: ({ state, event }) => mayRelease(state, event),
        },
        expire: {
          target: "free",
          guard: ({ state, event }) => mayExpire(state, event),
        },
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
  definitions: Machine.transitionDefinitions(leaseModel),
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
 * are the same pure functions the effect-machine model declares.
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

const TargetMachineEvents = Machine.events({
  drain: {},
  sent: {},
  failed: {},
  close: {},
});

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
export const targetModel = Machine.make({
  id: "arona/message-target",
  root: Machine.state({ states: { idle: {}, sending: {}, closed: {} } }),
  events: TargetMachineEvents,
}).handle({
  initial: { target: "idle" },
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

export const targetMachine: StateMachineTable<TargetState, TargetEvent> = buildTable({
  initial: "idle",
  states: ["idle", "sending", "closed"],
  events: ["drain", "sent", "failed", "close"],
  terminal: ["closed"],
  definitions: Machine.transitionDefinitions(targetModel),
});

/* -------------------------------------------------------------------------- */
/* Message root                                                               */
/* -------------------------------------------------------------------------- */

export type RootState = "open" | "closing" | "closed";
export type RootEvent = "close" | "closed";

const RootMachineEvents = Machine.events({
  close: {},
  closed: {},
});

/**
 * Closing a root is idempotent and single-flight.
 *
 * ```
 *   open ──close──▶ closing ──closed──▶ closed
 *     │                                  ▲
 *     └──────────────close───────────────┘
 * ```
 */
export const rootModel = Machine.make({
  id: "arona/message-root",
  root: Machine.state({ states: { open: {}, closing: {}, closed: {} } }),
  events: RootMachineEvents,
}).handle({
  initial: { target: "open" },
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

export const rootMachine: StateMachineTable<RootState, RootEvent> = buildTable({
  initial: "open",
  states: ["open", "closing", "closed"],
  events: ["close", "closed"],
  terminal: ["closed"],
  definitions: Machine.transitionDefinitions(rootModel),
});
