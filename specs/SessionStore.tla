---------------------------- MODULE SessionStore ----------------------------
\* A bounded TLA+ model of Arona's message-session protocol.
\*
\* It models the parts that are hard to see in the TypeScript stores:
\*   - compare-and-set on `version`
\*   - the closed/expired state machine
\*   - the single-writer lease and its TTL
\*
\* Run with:
\*   java -cp .tla2tools.jar tlc2.TLC -config SessionStore.cfg SessionStore.tla
\*
\* The TypeScript bounded checker in
\* packages/core/src/invariants.property.test.ts checks the same invariants
\* with fast-check, so this spec is a second, independent model.
\*
\* Safety alone is not the goal. `Fairness` makes the write and lease paths
\* live, and the liveness properties below fail if a writer can wait forever.
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS Writers, MaxNow, MaxVersion, TTL

VARIABLES status, version, state, expiresAt, now,
          leaseOwner, leaseUntil, leaseHolders, readVersion,
          writes, closes, removed

vars == <<status, version, state, expiresAt, now, leaseOwner, leaseUntil,
          leaseHolders, readVersion, writes, closes, removed>>

NONE == "none"
Pending == "pending"
Active == "active"
Closed == "closed"
Gone == "gone"

States == {"state-1", "state-2"}

Init ==
  /\ status = Pending
  /\ version = 0
  /\ state = NONE
  /\ expiresAt = MaxNow + 1
  /\ now = 0
  /\ leaseOwner = NONE
  /\ leaseUntil = 0
  /\ leaseHolders = {}
  /\ readVersion = [w \in Writers |-> 0]
  /\ writes = 0
  /\ closes = 0
  /\ removed = FALSE

Expired == expiresAt <= now
CanMutate == status \in {Pending, Active} /\ ~Expired

\* A writer observes the current version. Two writers may observe the same one.
Read(w) ==
  /\ CanMutate
  /\ readVersion' = [readVersion EXCEPT ![w] = version]
  /\ UNCHANGED <<status, version, state, expiresAt, now, leaseOwner,
                 leaseUntil, leaseHolders, writes, closes, removed>>

\* An interaction commits only if nobody bumped the version since its read.
Write(w, s) ==
  /\ CanMutate
  /\ readVersion[w] = version
  /\ version < MaxVersion
  /\ version' = version + 1
  /\ status' = Active
  /\ state' = s
  /\ writes' = writes + 1
  /\ UNCHANGED <<expiresAt, now, leaseOwner, leaseUntil, leaseHolders,
                 readVersion, closes, removed>>

\* The initial state write is explicitly version-free in the store API.
SetState(w, s) ==
  /\ CanMutate
  /\ readVersion[w] = version
  /\ status' = Active
  /\ state' = s
  /\ UNCHANGED <<version, expiresAt, now, leaseOwner, leaseUntil,
                 leaseHolders, readVersion, writes, closes, removed>>

Close ==
  /\ status \in {Pending, Active}
  /\ version < MaxVersion
  /\ status' = Closed
  /\ version' = version + 1
  /\ closes' = closes + 1
  /\ UNCHANGED <<state, expiresAt, now, leaseOwner, leaseUntil,
                 leaseHolders, readVersion, writes, removed>>

\* Expiry is a real transition, not only a stale `expiresAt` value: a session
\* becomes expired while it is still mutable, then the sweep can remove it.
Expire ==
  /\ status \in {Pending, Active}
  /\ ~Expired
  /\ expiresAt' = now
  /\ UNCHANGED <<status, version, state, now, leaseOwner, leaseUntil,
                 leaseHolders, readVersion, writes, closes, removed>>

Sweep ==
  /\ (status = Closed \/ Expired)
  /\ status' = Gone
  /\ state' = NONE
  /\ removed' = TRUE
  /\ UNCHANGED <<version, expiresAt, now, leaseOwner, leaseUntil,
                 leaseHolders, readVersion, writes, closes>>

Acquire(w) ==
  /\ CanMutate
  /\ (leaseOwner = NONE \/ leaseUntil <= now \/ leaseOwner = w)
  /\ leaseOwner' = w
  /\ leaseUntil' = now + TTL
  \* A takeover clears any stale belief held by the previous owner.
  /\ leaseHolders' = {w}
  /\ UNCHANGED <<status, version, state, expiresAt, now, readVersion,
                 writes, closes, removed>>

Renew(w) ==
  /\ CanMutate
  /\ leaseOwner = w
  /\ leaseUntil > now
  /\ leaseUntil' = now + TTL
  /\ UNCHANGED <<status, version, state, expiresAt, now, leaseOwner,
                 leaseHolders, readVersion, writes, closes, removed>>

Release(w) ==
  /\ leaseOwner = w
  /\ leaseOwner' = NONE
  /\ leaseUntil' = 0
  /\ leaseHolders' = leaseHolders \ {w}
  /\ UNCHANGED <<status, version, state, expiresAt, now, readVersion,
                 writes, closes, removed>>

Tick ==
  /\ now < MaxNow
  /\ now' = now + 1
  /\ UNCHANGED <<status, version, state, expiresAt, leaseOwner,
                 leaseUntil, leaseHolders, readVersion, writes, closes, removed>>

Next ==
  \/ \E w \in Writers : Read(w)
  \/ \E w \in Writers, s \in States : Write(w, s)
  \/ \E w \in Writers, s \in States : SetState(w, s)
  \/ \E w \in Writers : Acquire(w)
  \/ \E w \in Writers : Renew(w)
  \/ \E w \in Writers : Release(w)
  \/ Close
  \/ Expire
  \/ Sweep
  \/ Tick
  \/ UNCHANGED vars

\* --------------------------------------------------------------------------
\* Fairness
\* --------------------------------------------------------------------------

\* Without fairness the spec can always choose Tick and prove nothing about
\* progress. These are the actions a real store must eventually take when they
\* stay enabled: a writer acquires, commits and releases.
FairAcquire == \A w \in Writers : WF_vars(Acquire(w))
FairWrite == \A w \in Writers : WF_vars(\E s \in States : Write(w, s))
FairRelease == \A w \in Writers : WF_vars(Release(w))

Fairness == FairAcquire /\ FairWrite /\ FairRelease

Spec == Init /\ [][Next]_vars /\ Fairness

\* --------------------------------------------------------------------------
\* Safety
\* --------------------------------------------------------------------------

TypeOK ==
  /\ status \in {Pending, Active, Closed, Gone}
  /\ version \in 0..MaxVersion
  /\ state \in States \cup {NONE}
  /\ now \in 0..MaxNow
  /\ leaseOwner \in Writers \cup {NONE}
  /\ leaseHolders \subseteq Writers
  /\ readVersion \in [Writers -> 0..MaxVersion]
  /\ writes \in 0..MaxVersion
  /\ closes \in 0..MaxVersion

StateRequiresActive ==
  \* Pending never has committed state; closed may keep the last state for healing.
  /\ (status = Pending => state = NONE)
  /\ (state /= NONE => status \in {Active, Closed})

\* Every version bump is accounted for exactly once. Unlike the old
\* `writes <= version`, this can fail if a new action bumps the version without
\* incrementing either counter.
VersionAccounting == version = writes + closes

\* Tie the two lease representations together. The old `Cardinality <= 1`
\* check was preserved by construction; this one also catches a stale
\* `leaseHolders` entry beside a different `leaseOwner`.
LeaseMutualExclusion ==
  /\ Cardinality(leaseHolders) <= 1
  /\ (leaseOwner = NONE => leaseHolders = {})
  /\ (leaseOwner /= NONE => leaseHolders = {leaseOwner})

RemovedOnlyWhenGone ==
  removed => status = Gone

\* --------------------------------------------------------------------------
\* Temporal properties
\* --------------------------------------------------------------------------

VersionMonotonic == [][version' >= version]_vars

ClosedTerminal ==
  [][status = Closed => status' \in {Closed, Gone}]_vars

\* Ownership may change only after the previous lease expired.
LeaseOwnershipChangeRequiresExpiry ==
  [][(leaseOwner /= NONE /\ leaseOwner' /= NONE /\ leaseOwner /= leaseOwner')
      => leaseUntil <= now]_vars

\* Liveness: while the session stays mutable, a writer commits and a lease is
\* granted. The `[](CanMutate) ~>` form is important: a behaviour that closes the
\* session first may never write, and that is not a liveness violation.
EventuallyWrites == [](CanMutate) ~> (writes > 0)
EventuallyAcquires == [](CanMutate) ~> (leaseOwner /= NONE)

Constraint == now <= MaxNow /\ version <= MaxVersion

=============================================================================
