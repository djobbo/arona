# Modularity map and migration plan

This note is the working map for reducing duplication without flattening
provider-specific behavior. It records what already lives in one place, what is
still copied, and the order in which to extract it.

## Current shared core

| Layer       | Module                                  | Owns                                    |
| ----------- | --------------------------------------- | --------------------------------------- |
| Tree        | `core/src/message/node.ts`              | node shape, traversal, fingerprint      |
| Host        | `core/src/host/index.ts`                | interaction ids, freezing, commit latch |
| Index       | `core/src/message/interaction-index.ts` | routed ids, reindex listener, `handles` |
| Lifecycle   | `core/src/message/index.ts`             | root machines, mount/close/pause        |
| Target      | `core/src/message/target.ts`            | snapshot coalescing, send/edit/close    |
| Transitions | `core/src/session/advance.ts`           | session mutation decisions              |
| Lease       | `core/src/session/lease.ts`             | acquire/renew/release orchestration     |
| SQL         | `core/src/session/sql.ts`               | SQLite/D1/Postgres protocol             |
| Reliability | `core/src/reliability/*`                | gate, single-flight, retry, drain       |

All five platform targets already use `makeBotMessageTarget`; only the send
function and message ref are platform-specific.

## Duplication still present

### Platform hosts

Before this pass, each host kept its own map, listener, `interactionIds`,
`setInteractionIndex` and `handles`. They now use `InteractionIndex` from core.
The remaining host-specific parts are intentionally different:

- Discord indexes by `customId`, including modals.
- Slack indexes by action id, including modals and external selects.
- Teams indexes only `submit` nodes.
- Google Chat indexes every handler-bearing interactive node.
- Telegram indexes the encoded `callback_data`, not the raw custom id.

The commit sequence is still repeated: validate ids, serialize, index, notify,
record commit. A future `commit` helper could own the ordering, but the
serializers and callback hooks are platform-specific.

### Store protocol

`advance.ts` already owns transitions. The copies that remain are:

1. **Session field codec.** SQL (`snake_case`) and Dynamo (`camelCase`) both
   encode `props`/`state`/`timers` as JSON and flatten the message ref into
   three fields. Proposed module: `core/src/session/codec.ts` with
   `SessionFields`, `fieldsOf(session)` and `sessionOf(fields, label)`.
2. **Guard order and failure mapping.** Memory and Dynamo check the lease
   before the version; SQL, Redis, KV and File check the version first. The
   conformance kit does not pass a lease owner to `update`, so the divergence
   is invisible. Proposed module: `core/src/session/mutation.ts` with
   `decideMutation` and `mutationFailure`; the contract must pick one order
   (the documented one is lease-before-version).
3. **Paging.** SQL filters before `LIMIT`; memory/Redis/KV/Dynamo page over
   examined ids first. Proposed module: `core/src/session/paging.ts` with
   `pageCursor` and `pageOfIds`; then the kit must assert the chosen contract.
4. **DDL and migrations.** The column list is declared in `core/sql.ts`,
   Postgres DDL, three migration directories and the Dynamo item schema. A
   dialect-neutral column catalog can render SQLite/Postgres DDL and a contract
   test can compare the shipped `.sql` files with it.
5. **Conformance tests.** SQLite and Cloudflare property suites are ~91%
   identical, and several adapters duplicate lifecycle/paging assertions that
   the kit already owns. Extending the kit to support multiple candidates and
   adding leased-update, variable-limit, re-attach and close-idempotency ops
   would remove ~600–800 duplicated test lines and close real coverage gaps.

### Product packages

- Kit Discord/Slack pairs share `components/*` state logic; only view code is
  platform-specific. Do not extract the views.
- Agent `discord.ts` and `slack.ts` share the `AgentBlock` IR from
  `presentation.ts`. The block-to-component mapping stays platform-specific.
- Workflow/cloud/monetization/marketplace each have a memory and SQL store.
  Share the pure record codec and query helpers, not the SQL dialect.
- Tenancy/enterprise/inspector already share immutable-value and redaction
  helpers where it matters.

## Target module map

```text
packages/core/src/
  host/                  shared host lifecycle
  message/
    node.ts              tree
    interaction-index.ts routing table
    target.ts            coalescing target
    index.ts             root lifecycle
  session/
    schema.ts            public types and errors
    advance.ts           pure transition decisions
    mutation.ts          guard order + failure mapping
    codec.ts             neutral field bag
    paging.ts            cursor contract (planned)
    sql-schema.ts        dialect-neutral column catalog (planned)
    sql.ts               SQL adapter using the modules above
    lease.ts             lease orchestration
  reliability/           gate, single-flight, retry, drain
```

Provider packages keep only:

- their driver/open/migrate entry point,
- dialect DDL rendering or migration files,
- the atomic commit primitive (SQL UPDATE, Dynamo condition, Redis Lua, KV
  read-check-write, file rename),
- provider-specific TTL, prefix, GSI, and capacity behavior.

## Migration order

1. **Done:** `InteractionIndex` lives on `BotHost`; all five hosts inherit
   `interactionIds`/`setInteractionIndex`/`handles` and publish only after a
   successful serialize (Discord, Google Chat, Telegram).
2. **Done:** `closeResponseRoots` for Discord HTTP responses; session roots are
   no longer torn down by another interaction.
3. **Done:** `session/codec.ts`; SQL and DynamoDB both rebuild sessions through
   `sessionOf`. The SQL store also writes through `fieldsOf`.
4. **Done:** `PushTransport(id)` / `RequestTransport(id)` keep two platforms in
   one process distinct (`discord.gateway`, `slack.socket`, `slack.http`).
5. **Done:** kit adapters use one `commit($, decision)` step instead of 14
   copied update wrappers.
6. **Done:** all stores check a supplied lease before the version. The
   conformance `update` op now carries an optional lease owner and asserts
   `SessionLeaseLost` for a foreign lease even with a stale version.
7. **Done:** a portable page-walk test asserts every active session is visited
   exactly once when a closed record sits inside the scan. Page fullness stays
   provider-specific; DynamoDB cannot see closed ids in its active index.
8. **Done:** `session/mutation.ts` owns the guard precedence and the next-session
   decision. Memory, File, SQL, KV and DynamoDB use it; Redis mirrors the same
   order in its CAS script.
9. **Done:** `sendTargetError` and `cloud/src/limits.ts` remove the last small
   cross-file copies (target failure construction and page clamps).
10. **Done:** `hostLayer` / `targetLayer` / `mountPlatformMessage` are shared by
    all five platforms; the host and target statics delegate to them.
11. **Done:** the conformance kit supports multiple candidates. Cloudflare runs
    D1 and KV through it, and the duplicated SQLite/Cloudflare property suites
    are deleted.
12. **Done:** cloud memory and SQL stores call one `store-rules.ts`; a shared
    contract suite runs against both.
13. **Done:** core owns runtime redaction; inspector and `@arona/testing`
    compose it with event/timeline wrappers and exact-value replacement.
14. **Done:** `ControlPlane`, `EntitlementStore` and `Marketplace` expose narrow
    projections behind the unchanged facades.
15. **Done:** `@arona/plugin-vite` owns the Vite plugin, supervisor, orphan
    watchdog and budget previews; core no longer depends on Vite or dotenv.
16. **Next:** column catalog + migration contract test.
17. **Next:** commit-port kernel (`SessionRecordPort` + `makeSessionStore`) one
    adapter at a time.
18. **Next:** finish the cloud rule matrix if new aggregates are added, then
    split `workflow/src/runtime.ts`, `enterprise/src/audit.ts`,
    `agent/src/session.ts` and `inspector/src/store.ts` by role.

## DX and AI-agent rules

- One module per job; one exported service per boundary.
- A package's `index.ts` is the only public surface; internal folders are
  imported through barrels (see the traits).
- A service layer should own its resource and release it in a finalizer; never
  require callers to wire a second unrelated layer.
- Prefer a small pure module plus a thin Effect adapter over a generic god
  service. `advance.ts` is the model: the decision is pure and every store
  interprets it.
- Every extracted module gets a focused test at the seam, not only an
  end-to-end suite.
- Keep provider differences visible. A shared kernel must not hide an atomic
  commit behind a non-atomic abstraction.
