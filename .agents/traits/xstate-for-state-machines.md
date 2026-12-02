---
name: xstate-for-state-machines
subject: Project-owned TypeScript lifecycle and phase state machines.
requirement: Model every explicit or newly discovered implicit state machine
  with XState 6 createMachine, and host it with @xstate/effect when it needs to
  run Effects. Derive synchronous transition tables from the declaration with
  deriveMachineTable so one topology feeds both the actor and pure consumers.
  Keep guards and next-value helpers as pure functions shared by the handler
  and its tests.
applicability: Applies to project-owned TypeScript source and tests that encode
  lifecycle, connection, retry, or phase transitions. Small local flags that are
  not a protocol do not need a machine.
purpose: Makes legal transitions visible and exhaustive, keeps the declared
  topology and the synchronous runtime table from drifting apart, and uses the
  Effect runtime only where a machine actually executes.
---

Arona declares session, writer-lease, message-target, message-root, and gateway-login machines this way. `deriveMachineTable` converts a `createMachine` declaration into a pure table for synchronous consumers; `@xstate/effect` hosts machines that need Effect services, errors, or scopes. See `packages/core/src/state-machine/index.ts` and `packages/platform-discord/src/gateway/login.ts`.
