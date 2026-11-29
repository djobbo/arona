# Explicit state machines

These machines are defined in `packages/core/src/state-machine.ts`. Stores and
lifecycle objects call the transition functions; the tables are also used by
the property tests and the TLA+ model.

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
