# Explicit state machines

The machines are declared with [`@typeonce/effect-machine`](https://github.com/typeonce-dev/effect-machine)
and live in `packages/core/src/state-machine/index.ts` plus
`packages/platform-discord/src/gateway/login.ts`. The declarations are schema-first and
type-checked; the pure transition tables used by stores and synchronous
lifecycle objects are derived from them with `deriveMachineTable`, so there is
one source of truth. Each model is verified with
`MachineTest.check` (`machines.test.ts` and `gateway/login.test.ts`), the
property tests, and the bounded TLA+ model.

Machines that have side data beside their phase (the writer lease and the
gateway login) keep that data in explicit tagged values and use the same
effect-machine model for the legal transitions.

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

`destroy` is idempotent and fails a connecting login instead of leaving it
waiting. A new `login` after `failed` retries; `login` after `destroyed` fails
without starting any work. The runtime keeps the `Deferred` inside the
`connecting` state, and `settleLogin` only accepts a result if that exact
connection is still current, so a late gateway fiber cannot overwrite a
destroyed or retried login.
