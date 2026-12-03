# Explicit state machines

The machines are declared with [XState 6](https://stately.ai/docs/xstate)
`createMachine` and live in `packages/core/src/state-machine/index.ts` plus
`packages/platform-discord/src/gateway/login.ts`. They are hosted by
[`@xstate/effect`](https://github.com/statelyai/xstate/tree/main/packages/xstate-effect)
when they need to run. The pure transition tables used by stores and synchronous
lifecycle objects are derived from the same declarations with
`deriveMachineTable`, so there is one source of truth. Each table is checked
against its declaration (`machines.test.ts` and `gateway/login.test.ts`), the
session machine runs through `@xstate/effect` (`actor.test.ts`), and the
property tests and bounded TLA+ model cover the protocol.

Machines that have side data beside their phase (the writer lease and the
gateway login) keep that data in explicit tagged values. The XState declaration
owns the legal state graph; the pure `may*` and `heldAfter*` functions own the
guards and next values for the synchronous lease path.

## Message session

Stored status: `pending | active | closed`. `expiresAt` folds an expired record
into the logical `gone` state.

```
                 stateStored / interactionStored
   pending ─────────────────────────────────────▶ active
      │  messageAttached                            │  messageAttached
      └─────────────────┐                          │
                        ▼                          │
                      pending                      │
                                                   │ close
   pending / active ───────────────────────────────▶ closed
   pending / active / closed ───── sweep ──────────▶ gone
```

| From                      | Event             | To             | Meaning                                    |
| ------------------------- | ----------------- | -------------- | ------------------------------------------ |
| pending                   | stateStored       | active         | first `setState` after mount               |
| pending                   | interactionStored | active         | interaction committed before `setState`    |
| pending                   | messageAttached   | pending        | platform message is attached               |
| pending / active          | close             | closed         | explicit close                             |
| pending / active / closed | sweep             | gone           | record removed                             |
| closed                    | close             | closed         | idempotent close                           |
| closed                    | any mutation      | —              | rejected with `SessionClosed`              |
| any                       | past `expiresAt`  | gone (derived) | rejected with `SessionExpired` until swept |

`close` does not bump the version twice; `update` always bumps by one;
`setState` and `attachMessage` never bump.

## Writer lease

```
        acquire(owner)                 release(owner)
   free ───────────────▶ held(owner, until) ───────────────▶ free
     ▲                         │
     │        expire(now)      │ renew(owner) extends `until`
     └─────────────────────────┘
```

- A live lease (`until > now`) has exactly one owner.
- `acquire` by a different owner fails while the lease is live.
- `renew` cannot change the owner or resurrect an expired lease.
- Only the owner can release.
- Ownership changes only after the previous lease expired.

## Message target

```
   idle ──drain──▶ sending ──sent / failed──▶ idle
     │                │
     └──────close─────┴────────▶ closed (terminal)
```

`lastSent` only advances after a successful send. A failed send returns to
`idle` without poisoning the fingerprint cache, so the same snapshot can be
retried.

## Message root

```
   open ──close──▶ closing ──closed──▶ closed
     │                                  ▲
     └──────────────close───────────────┘
```

`close()` is single-flight: concurrent callers share one close effect, and a
later close is a no-op. `closed` is `true` while closing, so callers never use a
half-closed root.

## Gateway login

The Discord gateway client used to keep `user`, a pending `Deferred`, and a
`destroyed` boolean beside each other. That allowed a login after destroy to
start gateway work in a closed Scope, and a failed login to leave a rejected
`Deferred` that made every retry fail. The lifecycle is now explicit:

```
   idle ──login──▶ connecting ──gatewayReady──▶ ready
     ▲                 │                          │
     │                 └──gatewayFailed──▶ failed │
     │                                    │       │
     └────────────────login───────────────┘       │
   any ───────────────────────destroy─────────────▶ destroyed (terminal)
```

`destroy` is idempotent and interrupts a connecting login instead of leaving it
waiting. A new `login` after `failed` retries; `login` after `destroyed` fails
without starting any work. In production the machine is hosted by
`createEffectActor`; `connecting` invokes one Effect actor that runs the gateway
connection and returns a `Succeeded`/`Failed` outcome in the machine context.
Leaving `connecting` interrupts that actor, so a late gateway result cannot
overwrite a destroyed or retried login. `login` itself waits on a terminal
snapshot (`ready`, `failed` or `destroyed`) rather than a separate `Deferred`.

## Buffered interaction

A session interaction can arrive while another process holds the writer lease.
It used to be dropped immediately ("session is busy; retry the interaction"),
which loses a press the user already made. The wait is now explicit:

```
   idle ──arrive──▶ waiting ──start──▶ idle
                       │
                       └──expire──▶ idle
```

`withLeaseWithin` runs the `waiting` state until a deadline (1 second by
default, configurable through `interactionWindowMs` and `interactionRetryMs`).
`start` means the lease was acquired and the handler ran; `expire` means the
window closed and the press is dropped with a warning. The handler runs inside
the lease, so it is not a state of this machine. The deadline is well inside
Discord's three-second callback budget, so waiting is safer than losing the
action.

## Illegal transitions

`transition` returns `undefined` for an edge the declaration does not allow.
Callers used to coerce that with `?? "closed"`, which hid the mistake at the
exact call site that made it. `transitionOrThrow` now raises
`IllegalTransitionError` with the machine id, the current state, the event, and
the stable code `state-machine/illegal-transition`. Idempotent operations
(`pause` while paused, `close` on a closed root) keep an explicit early return
at the call site instead of relying on coercion.
