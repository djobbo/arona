---------------------------- MODULE SessionStore ----------------------------
\* A bounded TLA+ model of Arona's message-session protocol.
\*
\* It models the parts that are hard to see in the TypeScript stores:
\*   - compare-and-set on `version`
\*   - the closed/expired state machine
\*   - the single-writer lease and its TTL
\*
\* Run with:
\*   java -cp tla2tools.jar tlc2.TLC -config SessionStore.cfg SessionStore.tla
\*
\* The TypeScript bounded checker in
\* packages/core/src/invariants.property.test.ts checks the same invariants
\* with fast-check, so this spec is a second, independent model.
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS Writers, MaxNow, MaxVersion, TTL

VARIABLES status, version, state, expiresAt, now,
          leaseOwner, leaseUntil, leaseHolders, readVersion,
          writes, removed

vars == <<status, version, state, expiresAt, now, leaseOwner, leaseUntil,
          leaseHolders, readVersion, writes, removed>>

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
  /\ removed = FALSE

Expired == expiresAt <= now
CanMutate == status \in {Pending, Active} /\ ~Expired

\* A writer observes the current version. Two writers may observe the same one.
Read(w) ==
  /\ CanMutate
  /\ readVersion' = [readVersion EXCEPT ![w] = version]
  /\ UNCHANGED <<status, version, state, expiresAt, now, leaseOwner,
                 leaseUntil, leaseHolders, writes, removed>>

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
                 readVersion, removed>>

\* The initial state write is explicitly version-free in the store API.
SetState(w, s) ==
  /\ CanMutate
  /\ readVersion[w] = version
  /\ status' = Active
  /\ state' = s
  /\ UNCHANGED <<version, expiresAt, now, leaseOwner, leaseUntil,
                 leaseHolders, readVersion, writes, removed>>

Close ==
  /\ status \in {Pending, Active}
  /\ version < MaxVersion
  /\ status' = Closed
  /\ version' = version + 1
  /\ UNCHANGED <<state, expiresAt, now, leaseOwner, leaseUntil,
                 leaseHolders, readVersion, writes, removed>>

Sweep ==
  /\ (status = Closed \/ Expired)
  /\ status' = Gone
  /\ state' = NONE
  /\ removed' = TRUE
  /\ UNCHANGED <<version, expiresAt, now, leaseOwner, leaseUntil,
                 leaseHolders, readVersion, writes>>

Acquire(w) ==
  /\ CanMutate
  /\ (leaseOwner = NONE \/ leaseUntil <= now \/ leaseOwner = w)
  /\ leaseOwner' = w
  /\ leaseUntil' = now + TTL
  \* A takeover clears any stale belief held by the previous owner.
  /\ leaseHolders' = {w}
  /\ UNCHANGED <<status, version, state, expiresAt, now, readVersion,
                 writes, removed>>

Renew(w) ==
  /\ CanMutate
  /\ leaseOwner = w
  /\ leaseUntil > now
  /\ leaseUntil' = now + TTL
  /\ UNCHANGED <<status, version, state, expiresAt, now, leaseOwner,
                 leaseHolders, readVersion, writes, removed>>

Release(w) ==
  /\ leaseOwner = w
  /\ leaseOwner' = NONE
  /\ leaseUntil' = 0
  /\ leaseHolders' = leaseHolders \ {w}
  /\ UNCHANGED <<status, version, state, expiresAt, now, readVersion,
                 writes, removed>>

Tick ==
  /\ now < MaxNow
  /\ now' = now + 1
  /\ UNCHANGED <<status, version, state, expiresAt, leaseOwner,
                 leaseUntil, leaseHolders, readVersion, writes, removed>>

Next ==
  \/ \E w \in Writers : Read(w)
  \/ \E w \in Writers, s \in States : Write(w, s)
  \/ \E w \in Writers, s \in States : SetState(w, s)
  \/ \E w \in Writers : Acquire(w)
  \/ \E w \in Writers : Renew(w)
  \/ \E w \in Writers : Release(w)
  \/ Close
  \/ Sweep
  \/ Tick
  \/ UNCHANGED vars

Spec == Init /\ [][Next]_vars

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

StateRequiresActive ==
  \* Pending never has committed state; closed may keep the last state for healing.
  /\ (status = Pending => state = NONE)
  /\ (state /= NONE => status \in {Active, Closed})

NoLostUpdate ==
  \* Every interaction write bumps the version exactly once.
  writes <= version

LeaseMutualExclusion ==
  Cardinality(leaseHolders) <= 1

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

Constraint == now <= MaxNow /\ version <= MaxVersion

=============================================================================
