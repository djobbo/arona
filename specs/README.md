# SessionStore TLA+ model

`SessionStore.tla` is a bounded model of the message-session protocol:

- compare-and-set on `version`,
- the `pending → active → closed → gone` lifecycle,
- expiry,
- the single-writer lease and its TTL,
- two concurrent writers that may both read the same version.

## Run it

```bash
vpx specs/check.ts
# or, with a JDK already on PATH:
java -cp specs/.tla2tools.jar tlc2.TLC \
  -config specs/SessionStore.cfg specs/SessionStore.tla
```

`check.ts` downloads `.tla2tools.jar` into `specs/` (gitignored) on first use.
A JRE 21 was used for the recorded run.

## Recorded result

```
Model checking completed. No error has been found.
53348 states generated, 7632 distinct states found, 0 states left on queue.
The depth of the complete state graph search is 16.
```

Invariants checked:

- `TypeOK`
- `StateRequiresActive` — pending has no state; closed may keep its last state
- `VersionAccounting` — `version = writes + closes`; every bump is counted
  exactly once. This replaces `NoLostUpdate == writes <= version`, which could
  not fail by construction because `Write` incremented both counters together.
- `LeaseMutualExclusion` — at most one writer believes it holds the lease, and
  `leaseHolders` agrees with `leaseOwner` (the old cardinality check alone was
  preserved by construction)
- `RemovedOnlyWhenGone`

Temporal properties checked:

- `VersionMonotonic` — the version never decreases
- `ClosedTerminal` — closed only becomes gone
- `LeaseOwnershipChangeRequiresExpiry` — ownership can change hands only after
  the previous lease expired
- `EventuallyWrites` — under `FairWrite`, a writer commits
- `EventuallyAcquires` — under `FairAcquire`, a writer gets the lease

`Spec` now includes `Fairness` (`WF_vars` for acquire, write and release).
Without it the model could always choose `Tick` and the liveness properties
would say nothing. `check.ts` runs TLC with `-coverage 1`, so a zero-hit action
is visible in the report instead of silently proving nothing.

The search is bounded by `MaxNow = 5`, `MaxVersion = 4`, `TTL = 2` and two
writers. Exhaustive for that box, not for unbounded runs. Re-run
`vpx specs/check.ts` after changing the model; the state count in this note is
from the run before the fairness and liveness properties were added.

## What this does and does not prove

**Does:** for every interleaving of the modelled actions inside the bound, the
safety invariants hold, and the temporal properties hold on every behaviour.

**Does not:** prove that the TypeScript stores refine this model. That would
require a refinement mapping and a proof for each store. Instead, the
implementation is tied to the model by:

1. the explicit transition tables in `packages/core/src/state-machine/index.ts`,
2. the reference-model property test in
   `packages/core/src/invariants.property.test.ts`,
3. the differential conformance test across memory, D1 and KV in
   `packages/store-cloudflare/src/testing/property.test.ts`.

Those tests found several real divergences; their names and assertions are the
record.
