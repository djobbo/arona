---
name: effect-machine-for-state-machines
subject: Project-owned TypeScript lifecycle and phase state machines.
requirement: Model every explicit or newly discovered implicit state machine
  with @typeonce/effect-machine using schema-first, fully typed states and
  events; keep one declaration as the source of truth, derive any synchronous
  runtime table from it, share guards and next-value helpers between the model
  and runtime, and verify the model with MachineTest.
applicability: Applies to project-owned TypeScript source and tests that encode
  lifecycle, connection, retry, or phase transitions. Small local flags that are
  not a protocol do not need a machine.
purpose: Makes legal transitions visible and exhaustive, prevents the model and
  runtime rules from drifting apart, and avoids per-transition Effect execution
  in hot paths.
---

Arona declares session, writer-lease, message-target, message-root, and gateway-login machines this way. `deriveMachineTable` converts a declaration into a pure table for synchronous consumers; lease guards and next values are shared by the effect-machine model and `leaseTransition`. See `packages/core/src/state-machine/index.ts` and `packages/platform-discord/src/gateway/login.ts`.
