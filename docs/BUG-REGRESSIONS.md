# Bug regressions and traceability

The repository has 377 commits. Many are CI, publishing, docs and dependency
changes, and many bug fixes belong to the pre-`@effect/ui` React
implementation (`packages/reaccord`) that no longer exists. This table maps
every **behavioural** bug fix I could identify to the invariant it protects,
and to the test that now protects it. Where the original code is gone, the
entry says so rather than pretending a deleted package has a test.

## Historical fixes that still have a live invariant

| Commit                          | Bug                                                          | Invariant                   | Test                                                                            |
| ------------------------------- | ------------------------------------------------------------ | --------------------------- | ------------------------------------------------------------------------------- |
| `17bbb78`                       | Stale `unmountAfter` timer survived interaction termination. | I12                         | `core/src/message.test.ts` — early close clears the timer; timer fires once     |
| `a573e39`                       | Ephemeral Discord replies were edited as channel messages.   | I17                         | `discord/src/target.test.ts` — ephemeral uses `editReply`                       |
| `5179b98`                       | Code ran before the first message render was ready.          | target `ready` settles once | `target.property.test.ts`, `target.test.ts`                                     |
| `7695bed`                       | Stale interactions after a timeout.                          | I20                         | `discord/src/session.test.ts` — stale interaction heals from stored state       |
| `6e9b96d`, `77568d3`            | Hydration/context held an old message.                       | resume from snapshot        | `core/src/resume.test.ts`, `discord/src/session.test.ts`                        |
| `952c03d`                       | Missing button style produced the wrong default.             | I16                         | `discord/src/serialize.regression.test.ts` — every emitted style is 1..4        |
| `45e5045`                       | Thumbnail was not treated as a Section accessory.            | I14                         | `discord/src/serialize.test.ts`, `components.test.ts`                           |
| `42fa23d`                       | Canvas images were not attached/pre-rendered.                | media attachment            | `discord/src/components.test.ts`                                                |
| `dff4683`, `c1a415b`            | Modal values and modal fields were misread.                  | modal field rules           | `discord/src/components.test.ts`, `serialize.regression.test.ts`                |
| `8b1c175`, `be65906`, `58bc12b` | Optional/user/slash command parameters.                      | typed option getters        | `discord/src/commands/commands.test.ts`, `http.test.ts`                         |
| `403d45d`                       | Leases were not renewed while an interaction ran.            | I8, I9, I19                 | `core/src/invariants.property.test.ts`, `cloudflare/src/store.property.test.ts` |
| `99ef28c`                       | Session interactions were not serialised by TTL leases.      | I19                         | same, plus `discord/src/session.test.ts`                                        |
| `2afed22`                       | Worker profile mishandled pre-rendered URLs/files.           | I14                         | `discord/src/serialize.regression.test.ts`                                      |
| `bb62a72`                       | HTTP autocomplete/typed worker command JSON.                 | HTTP adapter                | `discord/src/http.test.ts`, `worker.test.ts`                                    |

## Historical fixes that are obsolete because the code was removed

| Commit                  | Bug                                          | Why it has no current test                             |
| ----------------------- | -------------------------------------------- | ------------------------------------------------------ |
| `48f883e`               | A single numeric JSX child was not rendered. | React reconciler removed; Effect UI children are typed |
| `27430db`               | Span/text links in the old renderer.         | Markdown is now passed to the platform unchanged       |
| `2b5b268`               | Circular dependencies in the old bundle.     | Different package graph; `vp` build enforces it        |
| `5d6e442`               | HMR dev-server bug.                          | Vite+ replaced the old dev server                      |
| publish/CI/readme fixes | Build or release process.                    | `pnpm build` / CI, not runtime behaviour               |

If you know a behavioural fix that is missing here, add it with the commit and
the invariant it protects; do not add a test that only restates the fix.

## Bugs found by this audit

The property tests found real divergence while being written:

| Where                           | Bug                                                                                                            | Fix                                                         |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| File store `readOrFail`         | Missing session was wrapped in `SessionStoreError` instead of `SessionNotFound`.                               | Fail with `SessionNotFound`                                 |
| D1 and KV `update`              | A pending session stayed `pending` after an interaction commit; memory/file set `active`.                      | Force the machine's `active` transition                     |
| D1/KV `close`                   | Closing a closed session bumped the version; KV also deleted the message index early.                          | Idempotent close; keep the index until sweep                |
| D1/KV mutations                 | Closed/expired records still accepted `update`/`setState`/`attachMessage`/`acquire`.                           | `checkSessionMutable` guard in every store                  |
| Both Discord wires              | A gallery silently dropped or mislabelled non-media children.                                                  | Reject non-Media/Canvas children                            |
| JSON wire                       | An empty modal was accepted; the builder path rejected it.                                                     | Require at least one modal component                        |
| Both Discord wires              | Checkbox/radio groups with no options passed in JSON but threw in builders.                                    | Require 1–25 options                                        |
| Both Discord wires              | Arbitrary numeric `style` values were passed through (e.g. `0`).                                               | Only accept 1–4, default to `Secondary`                     |
| `BotMessageTarget`              | `lastSent` advanced before the send, so a failed edit was never retried.                                       | Advance only after success; regression property             |
| `mountSessionMessage`           | A CAS conflict left the host pointing at an uncommitted version.                                               | Refresh from the store and re-point the host                |
| `mountSessionMessage`           | A lost renewal was ignored and the stale writer could still commit.                                            | Abort the write when the lease is lost                      |
| `BotNode.remove`                | Removing through a stale parent set `node.parent = null` without removing it from the real parent's children.  | Only clear `parent` when it is the receiver                 |
| `BotNode.append`/`insertBefore` | A node could be inserted into its own descendant, creating a cycle.                                            | Reject self/ancestor adoption                               |
| Gateway login                   | A failed connection left a rejected `Deferred`, so every later `login` failed instead of retrying.             | Explicit `loginModel`; `failed --login--> connecting`       |
| Gateway login                   | `destroy` did not fail a connecting login, and `login` after `destroy` started gateway work in a closed Scope. | `destroyed` is terminal; `settleLogin` rejects late results |

## How to run the checks

```bash
pnpm test                 # all packages, including property tests
pnpm check:types
# bounded formal model (needs Java):
java -cp specs/.tla2tools.jar tlc2.TLC -config specs/SessionStore.cfg specs/SessionStore.tla
```
