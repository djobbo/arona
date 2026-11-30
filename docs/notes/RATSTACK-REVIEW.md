# Ratstack review

Date: 2026-11-30. Reference: <https://ratstack.sh>. Arona keeps its documented
deviations (`vp`, explanatory comments, `@effect/ui`), so this review applies
the ratstack principles rather than copying its task runner or renderer.

## Fixed

| Finding                                                                                                                           | Evidence                                                                                              | Fix                                                                                                                                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vpr test` failed on a clean checkout because store and example tests resolve workspace packages through `dist`.                  | Removing `packages/*/dist` made `@arona/core` unresolvable.                                           | Root `test` builds `@arona/*` before `vp run -r test`. Proven with every `dist` removed.                                                                                                                  |
| A session lease renewal stopped forever after one store error, and `lost` stayed `false`.                                         | `withSessionLease` used `Effect.repeat`, which ends on the first failure.                             | The renewal loop now retries; it reports the lease lost only after a full TTL without a successful renewal. Added a transient-failure test and a persistent-failure test.                                 |
| Discord REST calls and Slack Web API calls had no timeout. Login could also hang in `reloadCommands` after the gateway was ready. | No timeout at either adapter; `reloadCommands` runs inside the login actor's connect effect.          | `DiscordRestTimeout` and `SlackClientTimeout` references default to 30 seconds; both adapters fail with their typed error. The timeout is configurable at composition. Added a Discord REST timeout test. |
| The gateway REST client ignored `apiBase`, so a configured proxy or test server only affected the gateway socket.                 | `DiscordGatewayClient.layer` built `DiscordRest.layer({ token })`.                                    | It now passes `apiBase` and `restTimeout`. Added a test that reads a guild through that base.                                                                                                             |
| The HTTP interaction endpoint read an unbounded body before verifying the signature.                                              | `request.text()` in `readInteraction`.                                                                | It now streams with a 1 MiB default bound and returns 413 before verification. Added a test.                                                                                                              |
| Shutdown opened one close request per rendered root.                                                                              | Two `concurrency: "unbounded"` close fan-outs.                                                        | Both Discord and Slack close at most 8 roots at once.                                                                                                                                                     |
| `reloadCommands` could send `null` command entries, or clear the whole list when every command lacked registration JSON.          | `commandBodies` mapped every command, including missing JSON.                                         | Invalid entries are skipped; an all-invalid list leaves the existing Discord commands unchanged. Added a filter test.                                                                                     |
| One Slack runtime was built per Bolt callback, and two files were unreachable.                                                    | `runBolt` called `Effect.runPromise` per event; `host/node.ts` and `client/bolt.ts` had no importers. | The client owns one `ManagedRuntime` and disposes it; the dead files are deleted.                                                                                                                         |
| Notes named deleted or moved test paths, and INVARIANTS described close/expired behaviour too broadly.                            | `docs/notes/INVARIANTS.md`, `docs/notes/BUG-REGRESSIONS.md`.                                          | Paths now match the repository; I4 records the `close` exception and the provider-timeout convention is explicit.                                                                                         |

## Remaining gaps

These are real and left explicit rather than hidden:

- `listActive` and KV `sweep` scan every session. The session store port has no
  bounded page. Add keyset paging before a deployment grows past the current
  store.
- Gateway and Slack event streams use `PubSub.unbounded`. A slow subscriber can
  grow memory; a measured bounded buffer is the next step.
- The gateway client forks one fiber per interaction with no admission bound.
  Discord's interaction volume is the current cap; measure before adding a
  semaphore that could delay an acknowledgement.
- `props` and `state` are still a caller JSON contract, not validated at the
  store boundary.
- The 30-second provider defaults and the 1 MiB body bound are conservative
  guesses, not production measurements. Override them with
  `DiscordRest.layer({ timeout })`, `AronaSlackClient.layer({ timeout })`, or
  `maxBodyBytes`.
- The Slack timeout is not exercised by a test; the Discord REST timeout proves
  the shared pattern.
- KV remains eventually consistent and has no atomic compare-and-set. It is
  documented as unsuitable for concurrent writers; use D1 when correctness under
  concurrency matters.

## Checks

```sh
vpr check          # 0 errors; unstable-API warnings remain deliberate
vpr test           # 19/19 tasks; also run after removing every dist directory
vpr build          # 13/13 tasks
vpr check:fallow   # no unused files; remaining export warnings are public surface
```
