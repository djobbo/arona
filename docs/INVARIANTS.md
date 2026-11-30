# Invariants

This is the catalogue of properties the code relies on but does not obviously
state. Each entry names where it is enforced and what checks it.

| ID  | Invariant                                                                                                                                                                   | Enforced by                                                                  | Checked by                                                             |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| I1  | A session id is stable and non-empty; `version` is a non-negative safe integer.                                                                                             | `MessageSession`, `makeSessionId`                                            | `invariants.property.test.ts` (id codec, store model)                  |
| I2  | `pending` records have no committed `state`.                                                                                                                                | `sessionMachine`                                                             | store model, TLA `StateRequiresActive`                                 |
| I3  | `closed` is terminal: no mutation can make it `pending` or `active`.                                                                                                        | `checkSessionMutable` in every store                                         | store model, TLA `ClosedTerminal`                                      |
| I4  | An expired record is logically `gone` even before `sweep`; mutations fail with `SessionExpired`.                                                                            | `sessionStateAt`, `checkSessionMutable`                                      | store model, conformance test                                          |
| I5  | `update` and `close` bump `version` exactly once; `setState`/`attachMessage` never bump it.                                                                                 | `memoryStore`, `fileStore`, `d1Store`, `kvStore`                             | store model + D1/KV differential test                                  |
| I6  | Compare-and-set: a write with a stale `expectedVersion` fails with `SessionConflict`; only one of two writers sharing a read can commit.                                    | CAS in every store                                                           | store model, TLA `NoLostUpdate`                                        |
| I7  | A message id maps to at most one session; `findByMessage` returns it until `sweep`.                                                                                         | message index / `message_id` column                                          | store model, conformance test                                          |
| I8  | A live lease has exactly one owner; another owner cannot acquire it.                                                                                                        | `leaseTransition`                                                            | lease property test, TLA `LeaseMutualExclusion`                        |
| I9  | `renew` never changes the owner or revives an expired lease; ownership changes only after expiry.                                                                           | `leaseTransition`                                                            | lease property test, TLA `LeaseOwnershipChangeRequiresExpiry`          |
| I10 | A target has at most one in-flight platform request; `closed` is terminal.                                                                                                  | `targetMachine`, `#drain`                                                    | `target.property.test.ts`                                              |
| I11 | `lastSent` advances only after a successful send, so a failed edit is retryable.                                                                                            | `BotMessageTarget.#drain`                                                    | `target.property.test.ts` (regression for the old pre-send assignment) |
| I12 | `close()` is single-flight and idempotent; the `unmountAfter` timer is cleared.                                                                                             | `rootMachine`, `#closeEffect`                                                | `message.test.ts`                                                      |
| I13 | `encodeInteractionId`/`parseInteractionId` round-trip; encoded ids fit Discord's 100-character limit when the key does.                                                     | `encodeInteractionId`, `parseInteractionId`, `BotHost.prepareInteractionIds` | `invariants.property.test.ts`                                          |
| I14 | A gallery contains only `Media`/`Canvas`; a modal contains at least one component; checkbox/radio groups contain 1–25 options.                                              | both Discord wires                                                           | `wire.property.test.ts`, `serialize.regression.test.ts`                |
| I15 | The Node and Worker wires accept/reject the same trees and emit the same component shape.                                                                                   | shared JSON wire                                                             | `wire.property.test.ts`                                                |
| I16 | Every emitted button style is `1..4`; missing/invalid styles fall back to `Secondary` (2).                                                                                  | `buttonStyle` in both wires                                                  | `serialize.regression.test.ts`                                         |
| I17 | An ephemeral interaction reply is edited with `editReply`, never as a channel message.                                                                                      | `DiscordMessageTarget.send`                                                  | `target.test.ts`                                                       |
| I18 | Slack output satisfies Block Kit rules: sections have text, accessories are buttons, actions contain 1–25 buttons.                                                          | `slack/src/serialize.ts`                                                     | `serialize.property.test.ts`                                           |
| I19 | A session interaction holds a renewed lease; losing the lease aborts the write instead of overwriting a concurrent writer.                                                  | `mountSessionMessageWith`                                                    | lease tests + code review; TLA model                                   |
| I20 | A stale interaction is healed from stored state, not applied to a version that no longer exists.                                                                            | `makeDiscordClient.handleSessionInteraction`                                 | `discord/src/session.test.ts`                                          |
| I21 | The node tree is acyclic; every child's `parent` points back to its parent; removing a node through a stale parent does not detach it from its real parent.                 | `BotNode.#assertCanAdopt`, `append`, `insertBefore`, `remove`                | `core/src/node.property.test.ts`                                       |
| I22 | A gateway login can retry after failure, but cannot start after `destroy`; `destroy` fails a connecting login and a late gateway result cannot overwrite a destroyed login. | `loginModel`, `loginMachine`, `settleLogin`                                  | `discord/src/gateway/login.test.ts`, `MachineTest.check`               |

## Bounded formal model

`specs/SessionStore.tla` models I2–I6, I8–I9 with two writers, a bounded clock
and a bounded version. TLC explored 53,348 states (7,632 distinct) with no
violation. See `specs/README.md`.

The TypeScript checker in `packages/core/src/invariants.property.test.ts` is a
second, independent implementation: a plain-JavaScript reference lifecycle
driven by fast-check. It also checks I7 and I13.

## Invariants that are conventions, not proofs

- Effects are the unit of async work; stores never call each other.
- The renderer owns the node tree; hosts only mutate nodes.
- A platform message id belongs to at most one session. The stores keep the
  latest binding, but callers must not attach the same message to two live
  sessions; doing so makes healing ambiguous.
- `props` and `state` must be JSON-serialisable for durable stores. This is a
  caller contract, not currently validated at runtime.
- `decodeProps` is responsible for reattaching live objects after a restart.
