# Invariants

This is the catalogue of properties the code relies on but does not obviously
state. Each entry names where it is enforced and what checks it.

| ID  | Invariant                                                                                                                                                                                              | Enforced by                                                                  | Checked by                                                                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| I1  | A session id is stable and non-empty; `version` is a non-negative safe integer.                                                                                                                        | `MessageSession`, `makeSessionId`                                            | `core/src/invariants.property.test.ts` (id codec, store model)                                         |
| I2  | `pending` records have no committed `state`.                                                                                                                                                           | `sessionMachine`                                                             | store model, TLA `StateRequiresActive`                                                                 |
| I3  | `closed` is terminal: no mutation can make it `pending` or `active`.                                                                                                                                   | `checkSessionMutable` in every store                                         | store model, TLA `ClosedTerminal`                                                                      |
| I4  | An expired record is logically `gone` even before `sweep`; `update`, `setState`, `attachMessage`, `acquire` and `renew` fail with `SessionExpired`. `close` stays idempotent so `sweep` can remove it. | `sessionStateAt`, `checkSessionMutable`, `advanceSession`                    | store model, conformance test                                                                          |
| I5  | `update` and `close` bump `version` exactly once; `setState`/`attachMessage` never bump it.                                                                                                            | `memoryStore`, `fileStore`, `D1.make`, `KV.make`, `SqliteStore.make`         | store model + D1/KV differential test                                                                  |
| I6  | Compare-and-set: a write with a stale `expectedVersion` fails with `SessionConflict`; only one of two writers sharing a read can commit.                                                               | CAS in every store                                                           | store model, TLA `VersionAccounting`                                                                   |
| I7  | A message id maps to at most one session; `findByMessage` returns it until `sweep`.                                                                                                                    | message index / `message_id` column                                          | store model, conformance test                                                                          |
| I8  | A live lease has exactly one owner; another owner cannot acquire it.                                                                                                                                   | `leaseTransition`                                                            | lease property test, TLA `LeaseMutualExclusion`                                                        |
| I9  | `renew` never changes the owner or revives an expired lease; ownership changes only after expiry.                                                                                                      | `leaseTransition`                                                            | lease property test, TLA `LeaseOwnershipChangeRequiresExpiry`                                          |
| I10 | A target has at most one in-flight platform request; `closed` is terminal.                                                                                                                             | `targetMachine`, `BotMessageTarget.run`                                      | `core/src/message/target.property.test.ts`                                                             |
| I11 | `lastSent` advances only after a successful send, so a failed edit is retryable.                                                                                                                       | `makeBotMessageTarget.run`                                                   | `core/src/message/target.property.test.ts` (regression for the old pre-send assignment)                |
| I12 | `close()` is single-flight and idempotent; the `unmountAfter` timer is cleared.                                                                                                                        | `rootMachine`, `BotMessageRoot.close`                                        | `core/src/message/message.test.ts`                                                                     |
| I13 | `encodeInteractionId`/`parseInteractionId` round-trip; encoded ids fit Discord's 100-character limit when the key does.                                                                                | `encodeInteractionId`, `parseInteractionId`, `BotHost.prepareInteractionIds` | `core/src/invariants.property.test.ts`                                                                 |
| I14 | A gallery contains only `Media`/`Canvas`; a modal contains at least one component; checkbox/radio groups contain 1–25 options.                                                                         | both Discord wires                                                           | `platform-discord/src/wire/property.test.ts`, `platform-discord/src/wire/serialize.regression.test.ts` |
| I15 | The Node and Worker wires accept/reject the same trees and emit the same component shape.                                                                                                              | shared JSON wire                                                             | `platform-discord/src/wire/property.test.ts`                                                           |
| I16 | Every emitted button style is `1..4`; missing/invalid styles fall back to `Secondary` (2).                                                                                                             | `buttonStyle` in both wires                                                  | `platform-discord/src/wire/serialize.regression.test.ts`                                               |
| I17 | An ephemeral interaction reply is edited with `editReply`, never as a channel message.                                                                                                                 | `DiscordMessageTarget.send`                                                  | `platform-discord/src/host/target.test.ts`                                                             |
| I18 | Slack output satisfies Block Kit rules: sections have text, accessories are buttons, actions contain 1–25 buttons.                                                                                     | `platform-slack/src/serialize/index.ts`                                      | `platform-slack/src/serialize/property.test.ts`                                                        |
| I19 | A session interaction holds a renewed lease; losing the lease aborts the write instead of overwriting a concurrent writer.                                                                             | `mountSessionMessageWith`                                                    | `core/src/session/session.test.ts`, `platform-discord/src/render/session.test.ts`; TLA model           |
| I20 | A stale interaction is healed from stored state, not applied to a version that no longer exists.                                                                                                       | `makeDiscordClient.handleSessionInteraction`                                 | `platform-discord/src/render/session.test.ts`                                                          |
| I21 | The node tree is acyclic; every child's `parent` points back to its parent; removing a node through a stale parent does not detach it from its real parent.                                            | `BotNode.#assertCanAdopt`, `append`, `insertBefore`, `remove`                | `core/src/message/node.property.test.ts`                                                               |
| I22 | A gateway login can retry after failure, but cannot start after `destroy`; `destroy` fails a connecting login and a late gateway result cannot overwrite a destroyed login.                            | `loginModel`, `loginMachine`, login actor                                    | `platform-discord/src/gateway/login.test.ts`, table check                                              |
| I23 | A press that loses the writer-lease race waits within `interactionWindowMs` and is dropped only after the deadline; a writer that releases in time never loses the press.                              | `withLeaseWithin`, `interactionMachine`                                      | `core/src/session/session.test.ts`, `platform-discord/src/render/session.test.ts`                      |
| I24 | Interactions and user messages are never dropped by the event bus; high-volume non-critical events use a bounded sliding lane.                                                                         | `makeEventBus`                                                               | `core/src/events.test.ts`                                                                              |
| I25 | The tree fingerprint changes for every visible edit (text, props, ids, order), so the target never skips a real change.                                                                                | `fingerprintNodes`, host commit walk                                         | `core/src/message/node.property.test.ts`, `platform-discord/src/host/host.test.ts`                     |
| I26 | A timer fire is a session write: it takes the writer lease, advances the version, stores the snapshot and the advanced timer record, and a one-shot that already fired is skipped on resume.           | `mountSessionMessageWith` timer hook, `makeTimers`                           | `core/src/message/timers.test.ts`, `platform-discord/src/render/timers.test.ts`                        |

## Bounded formal model

`specs/SessionStore.tla` models I2–I6, I8–I9 with two writers, a bounded clock
and a bounded version. TLC explored 53,348 states (7,632 distinct) with no
violation. See `specs/README.md`.

The TypeScript checker in `packages/core/src/invariants.property.test.ts` is a
second, independent implementation: a plain-JavaScript reference lifecycle
driven by fast-check. It also checks I7 and I13.

## Consistency model

The system is deliberately optimistic end-to-end. Name the linearization point
so "eventually consistent" is a decision, not a surprise:

| Store                        | `consistency` | Linearization point                          |
| ---------------------------- | ------------- | -------------------------------------------- |
| memory (`MemoryStore.layer`) | `strong`      | one `Ref.modify` over sessions/index/leases  |
| file (`FileStore.layer`)     | `strong`      | temp-file rename after a local CAS check     |
| SQLite / D1 (`sql`)          | `strong`      | the `UPDATE ... WHERE version = ?` statement |
| KV (`KV.layer`)              | `eventual`    | none; KV has no atomic compare-and-set       |

Consequences:

- A store write is the linearization point for a session. The platform message
  is an eventually consistent projection of that write: the host paints the
  optimistic version first and `recoverConflict` re-points it at the stored
  version if a CAS fails (I6, I20).
- Reads are read-your-writes locally until a conflict; `version` is monotonic
  and is the only ordering token callers should compare.
- `SessionStoreInconsistent` (`session/inconsistent-store`) is returned when the
  lease path receives a store whose `consistency` is not `strong`. `withLeaseOn`
  and `withLeaseWithin` are typed against `StrongMessageSessionStore`, and
  `mountSessionMessage` narrows at the boundary, so KV cannot silently
  overwrite a concurrent writer. KV remains usable for a single writer that
  does not mount resumable sessions.

## Error taxonomy

Every tagged error that can cross a boundary carries an optional `code` and
`repair`. `code` is stable and machine-readable; `repair` names the next action.
The factories in `session/schema.ts` and `message/target.ts`, plus the small
per-adapter factories, pair them at every production construction site. Codes
are namespaced by subsystem: `session/*`, `message/*`, `discord/*`, `slack/*`,
`gateway/*`, and `state-machine/*`. `IllegalTransitionError` uses
`state-machine/illegal-transition` and keeps the machine id, state and event.

The fields stay optional on the schema so a custom error can add its own, but
every built-in constructor supplies both.

The stream error codes `arona/http/body-too-large` and
`arona/http/body-unreadable` are internal: the handler turns them into a
rejected body rather than surfacing a tagged error.

## Invariants that are conventions, not proofs

- Effects are the unit of async work; stores never call each other.
- The renderer owns the node tree; hosts only mutate nodes.
- A platform message id belongs to at most one session. The stores keep the
  latest binding, but callers must not attach the same message to two live
  sessions; doing so makes healing ambiguous.
- `props` and `state` must be JSON-serialisable for durable stores. This is a
  caller contract, not currently validated at runtime.
- `decodeProps` is responsible for reattaching live objects after a restart.
- Each provider has one timeout at its adapter boundary
  (`DiscordRestTimeout`, `SlackClientTimeout`). The defaults are conservative
  guesses; override them at composition once a production latency baseline
  exists. A timeout stops the wait, not the remote effect.
