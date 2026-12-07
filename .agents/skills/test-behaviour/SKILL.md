---
name: test-behaviour
description: Pick the test shape that proves an Arona behaviour, then plant a bug and watch the test fail.
---

# Test a behaviour

Name the behaviour before writing the test. A test that recomputes the answer
with the code under test proves nothing.

## Pick the shape

- **Domain rule:** a property over generated inputs. Use `fast-check` through
  `it.prop`/`fc.assert`; keep generators small and assert the rule, not the
  implementation. Examples: `packages/core/src/invariants.property.test.ts`,
  `packages/platform-discord/src/wire/property.test.ts`,
  `packages/core/src/message/node.property.test.ts`.
- **History:** a model test that replays a generated command sequence against
  the real lifecycle. Drive the real actor with `send`/`waitFor` inside
  `Effect.scoped`; do not inject completion events. Examples:
  `packages/core/src/session/session.test.ts`,
  `packages/platform-discord/src/gateway/login.test.ts`.
- **One seam:** one example through a Layer, with the failure path included.
  Example: `packages/store-cloudflare/src/testing/property.test.ts`.

## Always plant a bug

1. Break the behaviour the test protects.
2. Run the test; it must fail for the expected reason.
3. Restore the code; it must pass.

## Reject

- Tautological tests: the expected value comes from the code under test.
- Change detectors: the test fails on any edit and names no rule.
- A second regression test for a behaviour the suite already proves; fix the
  gap in the existing test instead.

Run the focused suite first (`vpr --filter @arona/core test`), then the gate in
`AGENTS.md`.
